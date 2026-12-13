"use client";

import * as THREE from "three";
import type { SolarPlugin, SolarPluginContext } from "@/modules/lego/solar-host";
import { computeOrbitSlots } from "@/modules/live-concerts/shared";
import type { LiveConcert } from "@/modules/live-concerts/types";
import { getCatalog, openConcert, subscribeCatalog } from "@/modules/live-concerts/client/store";
import { sanitizeHexColor } from "@/components/security/sanitize";

/**
 * Up to 3 "live concert" planets orbiting the Sonic Star between/around the core planets.
 * When more concerts are live, one slot swaps every few seconds (shrink out → grow in).
 * Cheap on phones: 1 shared sphere, tiny shaders, 3 DOM labels, zero React re-renders.
 */

// Orbits sit in the gaps between the core planets (6.5 · 9.3 · 12.1 · 14.9).
const SLOTS = [
  { orbitRadius: 7.9, radius: 0.52, tilt: 0.1, speed: 0.07, phase: 1.1 },
  { orbitRadius: 10.7, radius: 0.58, tilt: -0.075, speed: 0.052, phase: 3.7 },
  { orbitRadius: 13.5, radius: 0.62, tilt: 0.055, speed: 0.04, phase: 5.5 },
];

const VERT = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vPosW;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vPosW = w.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

// Dark "stage" sphere with a ring of pulsing equalizer bars + accent rim light.
const FRAG = /* glsl */ `
  uniform vec3 uAccent;
  uniform float uTime;
  uniform float uFade;
  uniform float uPulse;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  varying vec2 vUv;
  void main() {
    vec3 n = normalize(vNormalW);
    vec3 v = normalize(cameraPosition - vPosW);
    vec3 l = normalize(-vPosW);
    float diff = max(dot(n, l), 0.0);
    float fres = pow(1.0 - max(dot(n, v), 0.0), 2.6);

    float cols = 28.0;
    float id = floor(vUv.x * cols);
    float h = 0.18 + 0.32 * abs(sin(id * 1.73 + uTime * (2.0 + mod(id, 3.0)) + uPulse * 2.0));
    float bar = step(abs(vUv.y - 0.5), h) * step(fract(vUv.x * cols), 0.62);
    float band = smoothstep(0.02, 0.0, abs(abs(vUv.y - 0.5) - 0.36)) * 0.6;

    vec3 base = vec3(0.025, 0.026, 0.04) * (0.4 + 0.9 * diff);
    vec3 col = base
      + uAccent * bar * (0.55 + 0.45 * uPulse) * (0.35 + 0.65 * diff)
      + uAccent * band * 0.5
      + uAccent * fres * 1.25;
    gl_FragColor = vec4(col, uFade);
  }
`;

function makeGlowTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,0.85)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.28)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const DEFAULT_ACCENT = "#FF2A85";

interface SlotRuntime {
  cfg: (typeof SLOTS)[number];
  angle: number;
  group: THREE.Group;
  mesh: THREE.Mesh;
  halo: THREE.Sprite;
  ping: THREE.Mesh;
  orbit: THREE.LineLoop;
  mat: THREE.ShaderMaterial;
  haloMat: THREE.SpriteMaterial;
  pingMat: THREE.MeshBasicMaterial;
  orbitMat: THREE.LineBasicMaterial;
  label: HTMLButtonElement;
  concert: LiveConcert | null;
  scale: number; // 0..1 swap animation
  labelKey: string;
  lastX: number;
  lastY: number;
}

function mount(ctx: SolarPluginContext) {
  const { scene, camera, container } = ctx;
  const disposables: Array<{ dispose: () => void }> = [];

  const sphere = new THREE.SphereGeometry(1, 40, 28);
  const ringGeo = new THREE.RingGeometry(1.0, 1.08, 64);
  const glowTex = makeGlowTexture();
  disposables.push(sphere, ringGeo, glowTex);

  // HTML label layer sits right above the core label layer, inside the fixed scene root.
  const layer = document.createElement("div");
  layer.setAttribute("data-lego", "live-concerts");
  layer.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:11;overflow:hidden;";
  (container.parentElement ?? container).appendChild(layer);

  const slots: SlotRuntime[] = SLOTS.map((cfg) => {
    const group = new THREE.Group();
    group.visible = false;
    scene.add(group);

    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      uniforms: {
        uAccent: { value: new THREE.Color("#FF2A85") },
        uTime: { value: 0 },
        uFade: { value: 1 },
        uPulse: { value: 0 },
      },
    });
    const mesh = new THREE.Mesh(sphere, mat);
    mesh.scale.setScalar(cfg.radius);
    group.add(mesh);

    const haloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color("#FF2A85"),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.55,
    });
    const halo = new THREE.Sprite(haloMat);
    halo.scale.setScalar(cfg.radius * 3.4);
    group.add(halo);

    // "On air" radar ping that keeps expanding from the planet.
    const pingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#FF2A85"),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      opacity: 0,
    });
    const ping = new THREE.Mesh(ringGeo, pingMat);
    group.add(ping);

    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 160; i++) {
      const a = (i / 160) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * cfg.orbitRadius, 0, Math.sin(a) * cfg.orbitRadius));
    }
    const orbitGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const orbitMat = new THREE.LineBasicMaterial({
      color: new THREE.Color("#FF2A85"),
      transparent: true,
      opacity: 0,
    });
    const orbit = new THREE.LineLoop(orbitGeo, orbitMat);
    orbit.rotation.x = cfg.tilt;
    orbit.visible = false;
    scene.add(orbit);

    disposables.push(mat, haloMat, pingMat, orbitGeo, orbitMat);

    const label = document.createElement("button");
    label.type = "button";
    label.style.cssText =
      "position:absolute;left:0;top:0;pointer-events:auto;display:none;cursor:pointer;" +
      "background:none;border:0;padding:10px 8px 4px;color:#F7F7F2;text-align:center;" +
      "font-family:'JetBrains Mono',ui-monospace,monospace;white-space:nowrap;will-change:transform;" +
      "text-shadow:0 2px 10px rgba(0,0,0,0.95);";
    layer.appendChild(label);

    const slot: SlotRuntime = {
      cfg,
      angle: cfg.phase,
      group,
      mesh,
      halo,
      ping,
      orbit,
      mat,
      haloMat,
      pingMat,
      orbitMat,
      label,
      concert: null,
      scale: 0,
      labelKey: "",
      lastX: -1,
      lastY: -1,
    };
    label.addEventListener("click", (e) => {
      e.stopPropagation();
      if (slot.concert && slot.scale > 0.5) openConcert(slot.concert.id);
    });
    return slot;
  });

  let catalogIds: string[] = [];
  let byId = new Map<string, LiveConcert>();
  const syncCatalog = () => {
    const { concerts } = getCatalog();
    catalogIds = concerts.map((c) => c.id);
    byId = new Map(concerts.map((c) => [c.id, c]));
    // Refresh live data (POV counts, hottest) for concerts already in orbit.
    for (const s of slots) {
      if (s.concert && byId.has(s.concert.id)) s.concert = byId.get(s.concert.id)!;
    }
  };
  syncCatalog();
  const unsubscribe = subscribeCatalog(syncCatalog);

  const assign = (slot: SlotRuntime, concert: LiveConcert) => {
    slot.concert = concert;
    const safeAccent = sanitizeHexColor(concert.accent, DEFAULT_ACCENT);
    const color = new THREE.Color(safeAccent);
    slot.mat.uniforms.uAccent.value.copy(color);
    slot.haloMat.color.copy(color);
    slot.pingMat.color.copy(color);
    slot.orbitMat.color.copy(color);
    slot.labelKey = "";
  };

  const renderLabel = (slot: SlotRuntime) => {
    const c = slot.concert!;
    const safeAccent = sanitizeHexColor(c.accent, DEFAULT_ACCENT);
    const safePovCount =
      typeof c.povCount === "number" && Number.isFinite(c.povCount) && c.povCount > 0
        ? Math.floor(c.povCount)
        : 0;
    const key = `${c.id}|${safeAccent}|${safePovCount}|${c.hottestPovId ? 1 : 0}|${c.recorded ?? ""}|${c.title}`;
    if (key === slot.labelKey) return;
    slot.labelKey = key;
    slot.label.setAttribute("aria-label", `Open ${c.recorded ? "concert recording" : "live concert"} ${c.title}`);

    // Safe DOM construction (zero innerHTML) keeps the scene readable next to core labels on phones.
    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:center;justify-content:center;gap:5px;font-size:9.5px;font-weight:700;letter-spacing:.14em;text-transform:uppercase";

    const dot = document.createElement("span");
    dot.style.cssText =
      "width:6px;height:6px;border-radius:50%;background:#FF2A85;box-shadow:0 0 10px #FF2A85;animation:lcPulse 1.4s ease-in-out infinite";
    row.appendChild(dot);

    const statusSpan = document.createElement("span");
    statusSpan.style.color = safeAccent;
    statusSpan.textContent = c.recorded ? "REC" : "LIVE";
    row.appendChild(statusSpan);

    const titleSpan = document.createElement("span");
    titleSpan.style.cssText = "max-width:128px;overflow:hidden;text-overflow:ellipsis";
    titleSpan.textContent = c.title;
    row.appendChild(titleSpan);

    if (c.hottestPovId) {
      const hotSpan = document.createElement("span");
      hotSpan.style.cssText =
        "padding:1px 5px;border-radius:999px;background:#FF4D1C;color:#07070A;font-size:8px;font-weight:800;letter-spacing:.12em";
      hotSpan.textContent = "🔥 HOT";
      row.appendChild(hotSpan);
    }

    if (safePovCount > 0) {
      const povSpan = document.createElement("span");
      povSpan.style.cssText = "color:rgba(156,163,175,.9);font-weight:600";
      povSpan.textContent = `${safePovCount} POV`;
      row.appendChild(povSpan);
    }

    slot.label.replaceChildren(row);
  };

  // Keyframes for the label pulse dot (scoped name, injected once).
  if (!document.getElementById("lc-plugin-style")) {
    const st = document.createElement("style");
    st.id = "lc-plugin-style";
    st.textContent = "@keyframes lcPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.7)}}";
    document.head.appendChild(st);
  }

  // Cache the canvas rect: reading it every frame right after label writes forces layout.
  let rect = container.getBoundingClientRect();
  let rectAt = performance.now();
  const refreshRect = () => {
    rect = container.getBoundingClientRect();
    rectAt = performance.now();
  };
  window.addEventListener("resize", refreshRect);

  const proj = new THREE.Vector3();
  const offset = new THREE.Vector3();
  let lastMs = performance.now();
  let globalFade = 1;

  const update = (nowMs: number) => {
    const dt = Math.min(0.05, Math.max(0, (nowMs - lastMs) / 1000));
    lastMs = nowMs;
    const t = nowMs / 1000;

    // Step aside while the user is inside a core planet / workspace.
    const focused = Boolean(ctx.getActivePlanet() || ctx.getActiveMoon());
    globalFade += ((focused ? 0 : 1) - globalFade) * Math.min(1, dt * 6);

    const wanted = computeOrbitSlots(catalogIds, Date.now(), slots.length);
    if (nowMs - rectAt > 2000) refreshRect();

    slots.forEach((slot, i) => {
      const wantId = wanted[i];
      const wantConcert = wantId ? byId.get(wantId) ?? null : null;

      // Swap animation: shrink out the old concert, then grow in the new one.
      const needsSwap = (slot.concert?.id ?? null) !== (wantConcert?.id ?? null);
      if (needsSwap) {
        slot.scale = Math.max(0, slot.scale - dt * 2.6);
        if (slot.scale <= 0.001) {
          if (wantConcert) assign(slot, wantConcert);
          else slot.concert = null;
        }
      } else if (slot.concert) {
        slot.scale = Math.min(1, slot.scale + dt * 1.6);
      }

      const visible = Boolean(slot.concert) && slot.scale > 0.001 && globalFade > 0.02;
      slot.group.visible = visible;
      slot.orbit.visible = visible;
      if (!visible) {
        if (slot.label.style.display !== "none") slot.label.style.display = "none";
        return;
      }

      const speed = focused ? 0.15 : 1;
      slot.angle += slot.cfg.speed * dt * speed;
      const r = slot.cfg.orbitRadius;
      slot.group.position.set(
        Math.cos(slot.angle) * r,
        Math.sin(slot.angle) * r * Math.sin(slot.cfg.tilt),
        Math.sin(slot.angle) * r
      );

      // easeOutBack pop
      const s = slot.scale;
      const pop = 1 + 2.2 * Math.pow(s - 1, 3) + 1.2 * Math.pow(s - 1, 2);
      slot.group.scale.setScalar(Math.max(0.001, pop));

      const pulse = 0.5 + 0.5 * Math.sin(t * 3.2 + i);
      const fade = globalFade * Math.min(1, s * 1.4);
      slot.mat.uniforms.uTime.value = t;
      slot.mat.uniforms.uPulse.value = pulse;
      slot.mat.uniforms.uFade.value = fade;
      slot.haloMat.opacity = (0.35 + 0.3 * pulse) * fade;
      slot.orbitMat.opacity = 0.13 * fade;
      slot.mesh.rotation.y += dt * 0.35;

      const pingT = ((t + i * 0.5) % 1.8) / 1.8;
      slot.ping.quaternion.copy(camera.quaternion);
      slot.ping.scale.setScalar(slot.cfg.radius * (1.15 + pingT * 1.9));
      slot.pingMat.opacity = (1 - pingT) * 0.55 * fade;

      // HTML label above the planet (only touch the DOM when it actually moves).
      renderLabel(slot);
      offset.set(0, slot.cfg.radius * 1.25 * pop, 0);
      proj.copy(slot.group.position).add(offset).project(camera);
      if (proj.z > 1 || fade < 0.15) {
        if (slot.label.style.display !== "none") slot.label.style.display = "none";
        return;
      }
      const x = (proj.x * 0.5 + 0.5) * rect.width;
      const y = (-proj.y * 0.5 + 0.5) * rect.height;
      if (slot.label.style.display !== "block") slot.label.style.display = "block";
      slot.label.style.opacity = String(Math.min(1, fade));
      if (Math.abs(x - slot.lastX) > 0.4 || Math.abs(y - slot.lastY) > 0.4) {
        slot.lastX = x;
        slot.lastY = y;
        slot.label.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }
    });
  };

  const handleTap = (clientX: number, clientY: number, isTouch: boolean) => {
    if (ctx.getActivePlanet() || ctx.getActiveMoon() || globalFade < 0.5) return false;
    refreshRect();
    let best: { id: string; d: number } | null = null;
    for (const slot of slots) {
      if (!slot.group.visible || !slot.concert || slot.scale < 0.6) continue;
      proj.copy(slot.group.position).project(camera);
      if (proj.z > 1) continue;
      const sx = rect.left + (proj.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-proj.y * 0.5 + 0.5) * rect.height;
      // on-screen radius of the planet
      offset.copy(slot.group.position).addScaledVector(camera.up, slot.cfg.radius).project(camera);
      const screenR = Math.abs((offset.y - proj.y) * 0.5 * rect.height);
      const d = Math.hypot(clientX - sx, clientY - sy);
      const reach = Math.max(screenR + 6, isTouch ? 30 : 16);
      if (d <= reach && (!best || d < best.d)) best = { id: slot.concert.id, d };
    }
    if (!best) return false;
    openConcert(best.id);
    return true;
  };

  return {
    update,
    handleTap,
    dispose() {
      unsubscribe();
      window.removeEventListener("resize", refreshRect);
      for (const s of slots) {
        scene.remove(s.group);
        scene.remove(s.orbit);
      }
      for (const d of disposables) d.dispose();
      layer.remove();
    },
  };
}

export const liveConcertsSolarPlugin: SolarPlugin = {
  id: "live-concerts",
  mount,
};
