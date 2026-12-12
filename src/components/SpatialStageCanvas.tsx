"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { BRAND_THEME } from "@/lib/brand-theme";

export interface SpatialOrbitalNode {
  id: string;
  label: string;
  sublabel?: string;
  color: string;
  active?: boolean;
  orbitRadius?: number;
  orbitSpeed?: number;
  orbitTilt?: number;
  initialAngle?: number;
}

interface SpatialStageCanvasProps {
  mode: "fan" | "war-room";
  nodes: SpatialOrbitalNode[];
  onNodeSelect?: (id: string) => void;
  audioElement?: HTMLMediaElement | null;
  isPlaying?: boolean;
  isProcessing?: boolean;
  /** Shifts the 3D centerpiece slightly left/right when a cinema frame or drawer is open */
  dockShift?: "center" | "left" | "right";
  /** Accent hex driving the primary core glow (defaults to Acid Volt #D9FF00) */
  accentHex?: string;
}

interface AudioRig {
  ctx: AudioContext;
  analyser: AnalyserNode;
  bins: Uint8Array<ArrayBuffer>;
}

const mediaAudioCache = new WeakMap<HTMLMediaElement, AudioRig>();

function attachWebAudioAnalyser(el: HTMLMediaElement | null): AudioRig | null {
  if (!el || typeof window === "undefined") return null;
  const existing = mediaAudioCache.get(el);
  if (existing) {
    if (existing.ctx.state === "suspended") {
      existing.ctx.resume().catch(() => {});
    }
    return existing;
  }
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.82;
    const source = ctx.createMediaElementSource(el);
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const rig: AudioRig = {
      ctx,
      analyser,
      bins: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
    };
    mediaAudioCache.set(el, rig);
    return rig;
  } catch {
    return null;
  }
}

export function SpatialStageCanvas({
  mode,
  nodes,
  onNodeSelect,
  audioElement = null,
  isPlaying = false,
  isProcessing = false,
  dockShift = "center",
  accentHex = BRAND_THEME.volt,
}: SpatialStageCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoveredNode, setHoveredNode] = useState<{
    id: string;
    label: string;
    sublabel?: string;
    x: number;
    y: number;
  } | null>(null);
  const [fallback2d, setFallback2d] = useState(false);

  // Keep latest props accessible inside the 60fps animation loop without tearing down WebGL
  const stateRef = useRef({
    nodes,
    onNodeSelect,
    audioElement,
    isPlaying,
    isProcessing,
    dockShift,
    accentHex,
  });
  stateRef.current = {
    nodes,
    onNodeSelect,
    audioElement,
    isPlaying,
    isProcessing,
    dockShift,
    accentHex,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    // -------------------------------------------------------------------------
    // Try initializing WebGLRenderer (with automatic 2D Canvas fallback if disabled)
    // -------------------------------------------------------------------------
    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      renderer = null;
    }

    if (!renderer) {
      setFallback2d(true);
      const ctx2d = canvas.getContext("2d");
      if (!ctx2d) return;

      let raf2d = 0;
      let rot2d = 0;
      const resize2d = () => {
        const w = container.clientWidth || window.innerWidth;
        const h = container.clientHeight || window.innerHeight;
        canvas.width = w;
        canvas.height = h;
      };
      resize2d();
      window.addEventListener("resize", resize2d);

      const draw2d = () => {
        raf2d = requestAnimationFrame(draw2d);
        rot2d += 0.008;
        const w = canvas.width;
        const h = canvas.height;
        ctx2d.clearRect(0, 0, w, h);

        const shiftX =
          stateRef.current.dockShift === "left"
            ? -w * 0.18
            : stateRef.current.dockShift === "right"
              ? w * 0.18
              : 0;
        const cx = w / 2 + shiftX;
        const cy = h / 2;
        const r = Math.min(w, h) * 0.22;

        // Ambient stage glow
        const grad = ctx2d.createRadialGradient(cx, cy, r * 0.1, cx, cy, r * 2.1);
        grad.addColorStop(0, "rgba(217, 255, 0, 0.16)");
        grad.addColorStop(0.5, "rgba(0, 229, 255, 0.08)");
        grad.addColorStop(1, "rgba(7, 7, 10, 0)");
        ctx2d.fillStyle = grad;
        ctx2d.fillRect(0, 0, w, h);

        // Orbital rings
        for (let i = 0; i < 3; i++) {
          ctx2d.save();
          ctx2d.translate(cx, cy);
          ctx2d.rotate(rot2d * (i % 2 === 0 ? 1 : -0.7) + i * 0.9);
          ctx2d.strokeStyle =
            i === 0 ? "rgba(217,255,0,0.45)" : "rgba(0,229,255,0.32)";
          ctx2d.lineWidth = 1.4;
          ctx2d.beginPath();
          ctx2d.ellipse(0, 0, r * (1.2 + i * 0.25), r * (0.45 + i * 0.1), 0, 0, Math.PI * 2);
          ctx2d.stroke();
          ctx2d.restore();
        }

        // Geodesic circle core
        ctx2d.strokeStyle = "rgba(217,255,0,0.65)";
        ctx2d.lineWidth = 1.6;
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, r * 0.72, 0, Math.PI * 2);
        ctx2d.stroke();
      };
      draw2d();

      return () => {
        cancelAnimationFrame(raf2d);
        window.removeEventListener("resize", resize2d);
      };
    }

    // -------------------------------------------------------------------------
    // Full 60fps Three.js Spatial Stage Scene
    // -------------------------------------------------------------------------
    setFallback2d(false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x07070a, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x07070a, 0.042);

    const camera = new THREE.PerspectiveCamera(
      46,
      (container.clientWidth || window.innerWidth) /
        Math.max(1, container.clientHeight || window.innerHeight),
      0.1,
      100
    );
    camera.position.set(0, 0.35, 8.6);

    const resize = () => {
      if (!renderer || !container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      camera.aspect = w / h;
      // Pull camera slightly further back on narrow mobile viewports so rings fit gracefully
      camera.position.z = w < 640 ? 10.6 : 8.4;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    resize();
    window.addEventListener("resize", resize);

    // Sculptural Stage Lighting
    const ambientLight = new THREE.AmbientLight(0xf7f7f2, 0.55);
    scene.add(ambientLight);

    const voltLight = new THREE.PointLight(0xd9ff00, 18, 22, 1.5);
    voltLight.position.set(-4.5, 3.2, 4.2);
    scene.add(voltLight);

    const cyanLight = new THREE.PointLight(0x00e5ff, 16, 22, 1.5);
    cyanLight.position.set(4.8, -2.2, 4.4);
    scene.add(cyanLight);

    const coralRimLight = new THREE.PointLight(0xff4d1c, 12, 20, 1.6);
    coralRimLight.position.set(0, 4.5, -4.5);
    scene.add(coralRimLight);

    // Master Orbital Root Group (rotates with drag/inertia + docks smoothly)
    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    // 1. Central Sculptural Core (deformable vertex sphere + wireframe shell)
    const coreGeo = new THREE.IcosahedronGeometry(
      mode === "war-room" ? 1.65 : 1.48,
      mode === "war-room" ? 2 : 3
    );
    const basePositions = new Float32Array(
      coreGeo.attributes.position.array.length
    );
    basePositions.set(coreGeo.attributes.position.array);

    const coreMat = new THREE.MeshPhysicalMaterial({
      color: 0x0e1017,
      metalness: 0.88,
      roughness: 0.16,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
      emissive: new THREE.Color(
        mode === "war-room" ? BRAND_THEME.cyan : BRAND_THEME.volt
      ),
      emissiveIntensity: 0.16,
      flatShading: mode === "war-room",
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    rootGroup.add(coreMesh);

    const wireGeo = new THREE.IcosahedronGeometry(
      mode === "war-room" ? 1.88 : 1.72,
      2
    );
    const wireMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(
        mode === "war-room" ? BRAND_THEME.cyan : BRAND_THEME.volt
      ),
      wireframe: true,
      transparent: true,
      opacity: mode === "war-room" ? 0.34 : 0.28,
    });
    const wireMesh = new THREE.Mesh(wireGeo, wireMat);
    rootGroup.add(wireMesh);

    // 2. Floating Orbital Laser Stage Rings
    const ringConfigs =
      mode === "war-room"
        ? [
            { r: 2.55, tube: 0.015, color: 0xd9ff00, rx: 1.38, ry: 0.12, op: 0.72 },
            { r: 3.15, tube: 0.012, color: 0x00e5ff, rx: 1.15, ry: -0.45, op: 0.55 },
            { r: 3.75, tube: 0.01, color: 0xff4d1c, rx: 1.52, ry: 0.35, op: 0.38 },
          ]
        : [
            { r: 2.38, tube: 0.018, color: 0xd9ff00, rx: 1.24, ry: 0.28, op: 0.82 },
            { r: 2.95, tube: 0.014, color: 0x00e5ff, rx: 0.92, ry: -0.58, op: 0.62 },
            { r: 3.45, tube: 0.011, color: 0xff4d1c, rx: 1.48, ry: 0.18, op: 0.42 },
          ];

    const ringMeshes: THREE.Mesh[] = [];
    for (const cfg of ringConfigs) {
      const geo = new THREE.TorusGeometry(cfg.r, cfg.tube, 16, 128);
      const mat = new THREE.MeshBasicMaterial({
        color: cfg.color,
        transparent: true,
        opacity: cfg.op,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = cfg.rx;
      mesh.rotation.y = cfg.ry;
      rootGroup.add(mesh);
      ringMeshes.push(mesh);
    }

    // War Room Sweeping Radar Arc
    let radarSweepMesh: THREE.Mesh | null = null;
    if (mode === "war-room") {
      const sweepGeo = new THREE.RingGeometry(1.9, 3.8, 32, 1, 0, Math.PI * 0.22);
      const sweepMat = new THREE.MeshBasicMaterial({
        color: 0xd9ff00,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.12,
      });
      radarSweepMesh = new THREE.Mesh(sweepGeo, sweepMat);
      radarSweepMesh.rotation.x = Math.PI / 2;
      rootGroup.add(radarSweepMesh);
    }

    // 3. Ambient 3D Concert Particle Nebula
    const particleCount = 640;
    const pPositions = new Float32Array(particleCount * 3);
    const pColors = new Float32Array(particleCount * 3);
    const cVolt = new THREE.Color(BRAND_THEME.volt);
    const cCyan = new THREE.Color(BRAND_THEME.cyan);
    const cCoral = new THREE.Color(BRAND_THEME.coral);
    const cBone = new THREE.Color(BRAND_THEME.ink);

    for (let i = 0; i < particleCount; i++) {
      const radius = 3.2 + Math.random() * 8.5;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      pPositions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      pPositions[i * 3 + 1] = radius * Math.cos(phi) * 0.65;
      pPositions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);

      const pick = i % 10;
      const col =
        pick < 4 ? cVolt : pick < 7 ? cCyan : pick < 9 ? cBone : cCoral;
      pColors[i * 3] = col.r;
      pColors[i * 3 + 1] = col.g;
      pColors[i * 3 + 2] = col.b;
    }

    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(pPositions, 3)
    );
    particleGeo.setAttribute("color", new THREE.BufferAttribute(pColors, 3));
    const particleMat = new THREE.PointsMaterial({
      size: 0.055,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const particles = new THREE.Points(particleGeo, particleMat);
    scene.add(particles);

    // 4. Interactive Clickable Orbital Satellite Nodes Group
    const satellitesGroup = new THREE.Group();
    rootGroup.add(satellitesGroup);

    interface SatelliteEntry {
      id: string;
      label: string;
      sublabel?: string;
      mesh: THREE.Mesh;
      halo: THREE.Mesh;
      orbitRadius: number;
      orbitSpeed: number;
      orbitTilt: number;
      angle: number;
    }

    let satelliteEntries: SatelliteEntry[] = [];
    let lastNodeSig = "";

    const rebuildSatellites = (nodeList: SpatialOrbitalNode[]) => {
      const sig = nodeList
        .map((n) => `${n.id}:${n.color}:${n.active ? 1 : 0}`)
        .join("|");
      if (sig === lastNodeSig) return;
      lastNodeSig = sig;

      // Clear previous
      while (satellitesGroup.children.length > 0) {
        const child = satellitesGroup.children.pop();
        if (child) {
          satellitesGroup.remove(child);
        }
      }
      satelliteEntries = [];

      const count = Math.max(1, nodeList.length);
      nodeList.slice(0, 12).forEach((item, idx) => {
        const col = new THREE.Color(item.color || BRAND_THEME.volt);
        const radius =
          item.orbitRadius ??
          (mode === "war-room"
            ? 2.55 + (idx % 3) * 0.55
            : 2.55 + (idx % 2) * 0.45);
        const speed = item.orbitSpeed ?? 0.22 + (idx % 3) * 0.06;
        const tilt = item.orbitTilt ?? ((idx % 3) - 1) * 0.42;
        const angle = item.initialAngle ?? (idx / count) * Math.PI * 2;

        const sphereGeo = new THREE.SphereGeometry(
          item.active ? 0.2 : 0.145,
          20,
          20
        );
        const sphereMat = new THREE.MeshStandardMaterial({
          color: col,
          emissive: col,
          emissiveIntensity: item.active ? 1.4 : 0.75,
          roughness: 0.2,
          metalness: 0.4,
        });
        const mesh = new THREE.Mesh(sphereGeo, sphereMat);
        mesh.userData = { nodeId: item.id, label: item.label, sublabel: item.sublabel };

        const haloGeo = new THREE.RingGeometry(
          item.active ? 0.28 : 0.21,
          item.active ? 0.34 : 0.25,
          32
        );
        const haloMat = new THREE.MeshBasicMaterial({
          color: col,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: item.active ? 0.92 : 0.48,
        });
        const halo = new THREE.Mesh(haloGeo, haloMat);
        mesh.add(halo);

        satellitesGroup.add(mesh);
        satelliteEntries.push({
          id: item.id,
          label: item.label,
          sublabel: item.sublabel,
          mesh,
          halo,
          orbitRadius: radius,
          orbitSpeed: speed,
          orbitTilt: tilt,
          angle,
        });
      });
    };

    rebuildSatellites(stateRef.current.nodes);

    // -------------------------------------------------------------------------
    // Pointer Orbit Drag + Raycaster Click/Hover on 3D Satellites
    // -------------------------------------------------------------------------
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(-10, -10);
    let isDragging = false;
    let pointerDownPos = { x: 0, y: 0 };
    let lastPointer = { x: 0, y: 0 };
    let dragVelX = 0;
    let dragVelY = 0;
    let targetRotX = 0.12;
    let targetRotY = 0;

    const updateNdc = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      pointerNdc.y =
        -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    };

    const onPointerDown = (e: PointerEvent) => {
      isDragging = true;
      pointerDownPos = { x: e.clientX, y: e.clientY };
      lastPointer = { x: e.clientX, y: e.clientY };
      updateNdc(e.clientX, e.clientY);
    };

    const onPointerMove = (e: PointerEvent) => {
      updateNdc(e.clientX, e.clientY);
      if (isDragging) {
        const dx = e.clientX - lastPointer.x;
        const dy = e.clientY - lastPointer.y;
        lastPointer = { x: e.clientX, y: e.clientY };
        dragVelY = dx * 0.0065;
        dragVelX = dy * 0.0055;
        targetRotY += dragVelY;
        targetRotX = Math.max(-0.9, Math.min(0.9, targetRotX + dragVelX));
      } else {
        // Raycast hover check against 3D orbital nodes
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(
          satelliteEntries.map((s) => s.mesh),
          false
        );
        if (hits.length > 0) {
          const data = hits[0].object.userData as {
            nodeId: string;
            label: string;
            sublabel?: string;
          };
          canvas.style.cursor = "pointer";
          setHoveredNode({
            id: data.nodeId,
            label: data.label,
            sublabel: data.sublabel,
            x: e.clientX,
            y: e.clientY,
          });
        } else {
          canvas.style.cursor = "grab";
          setHoveredNode(null);
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!isDragging) return;
      isDragging = false;
      const dist = Math.hypot(
        e.clientX - pointerDownPos.x,
        e.clientY - pointerDownPos.y
      );
      if (dist < 8) {
        updateNdc(e.clientX, e.clientY);
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(
          satelliteEntries.map((s) => s.mesh),
          false
        );
        if (hits.length > 0) {
          const nodeId = hits[0].object.userData?.nodeId as string | undefined;
          if (nodeId) {
            stateRef.current.onNodeSelect?.(nodeId);
          }
        }
      }
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);

    // -------------------------------------------------------------------------
    // 60fps Audio-Reactive Animation Loop
    // -------------------------------------------------------------------------
    let rafId = 0;
    let lastFrameMs = performance.now();
    let elapsed = 0;
    const posAttr = coreGeo.attributes.position;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const nowMs = performance.now();
      const dt = Math.min(0.05, Math.max(0, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      elapsed += dt;
      const cur = stateRef.current;

      rebuildSatellites(cur.nodes);

      // Live Web Audio API FFT Sampling (bass + vocal/mids)
      let bassEnergy = 0;
      let midEnergy = 0;
      const rig = cur.audioElement
        ? attachWebAudioAnalyser(cur.audioElement)
        : null;

      if (rig && cur.isPlaying) {
        rig.analyser.getByteFrequencyData(rig.bins);
        let bassSum = 0;
        for (let i = 0; i < 8; i++) bassSum += rig.bins[i] || 0;
        let midSum = 0;
        for (let i = 8; i < 36; i++) midSum += rig.bins[i] || 0;
        bassEnergy = bassSum / (8 * 255);
        midEnergy = midSum / (28 * 255);
      }

      // Smooth harmonic pulse when processing or playing (fallback if audio context silent)
      if (cur.isProcessing) {
        bassEnergy = Math.max(
          bassEnergy,
          0.35 + 0.35 * Math.abs(Math.sin(elapsed * 5.2))
        );
        midEnergy = Math.max(
          midEnergy,
          0.25 + 0.3 * Math.abs(Math.cos(elapsed * 7.4))
        );
      } else if (cur.isPlaying && bassEnergy < 0.04) {
        bassEnergy = 0.22 + 0.22 * Math.pow(Math.abs(Math.sin(elapsed * 3.14)), 2);
        midEnergy = 0.18 + 0.16 * Math.abs(Math.cos(elapsed * 4.7));
      } else {
        bassEnergy = Math.max(
          bassEnergy,
          0.05 + 0.04 * Math.sin(elapsed * 1.4)
        );
      }

      // Smooth inertial orbit rotation
      if (!isDragging) {
        dragVelX *= 0.92;
        dragVelY *= 0.92;
        targetRotY += (cur.isProcessing ? 0.45 : 0.14) * dt + dragVelY;
        targetRotX = Math.max(-0.9, Math.min(0.9, targetRotX + dragVelX));
      }
      rootGroup.rotation.y += (targetRotY - rootGroup.rotation.y) * 0.09;
      rootGroup.rotation.x += (targetRotX - rootGroup.rotation.x) * 0.09;

      // Smooth Cinema / Drawer Docking Offset
      const desiredX =
        cur.dockShift === "left" ? -2.35 : cur.dockShift === "right" ? 2.35 : 0;
      const desiredScale = cur.dockShift === "center" ? 1 : 0.86;
      rootGroup.position.x += (desiredX - rootGroup.position.x) * 0.06;
      const nextScale =
        rootGroup.scale.x + (desiredScale - rootGroup.scale.x) * 0.06;
      rootGroup.scale.setScalar(nextScale);

      // Update core emissive color to active brand accent
      coreMat.emissive.lerp(new THREE.Color(cur.accentHex), 0.08);
      coreMat.emissiveIntensity = 0.14 + bassEnergy * 0.65;
      wireMat.color.lerp(new THREE.Color(cur.accentHex), 0.08);
      wireMat.opacity = 0.22 + midEnergy * 0.45;

      // Audio-reactive vertex displacement on the central geodesic Sonic Core
      const amp = 0.045 + bassEnergy * 0.26;
      const freq = 2.4 + midEnergy * 2.2;
      for (let i = 0; i < posAttr.count; i++) {
        const bx = basePositions[i * 3];
        const by = basePositions[i * 3 + 1];
        const bz = basePositions[i * 3 + 2];
        const wave =
          Math.sin(bx * freq + elapsed * 2.8) *
          Math.cos(by * freq + elapsed * 2.1) *
          Math.sin(bz * freq + elapsed * 1.9);
        const factor = 1 + wave * amp + bassEnergy * 0.09;
        posAttr.setXYZ(i, bx * factor, by * factor, bz * factor);
      }
      posAttr.needsUpdate = true;

      // Pulse & rotate orbital laser rings
      ringMeshes.forEach((ring, idx) => {
        ring.rotation.z += dt * (idx % 2 === 0 ? 0.28 : -0.22) * (1 + bassEnergy * 2.2);
        const ringPulse = 1 + bassEnergy * (0.08 + idx * 0.04);
        ring.scale.setScalar(ringPulse);
      });

      if (radarSweepMesh) {
        radarSweepMesh.rotation.z -= dt * 1.15;
      }

      // Orbit clickable stage/clip satellites
      satelliteEntries.forEach((sat) => {
        sat.angle += dt * sat.orbitSpeed * (1 + bassEnergy * 0.8);
        const r = sat.orbitRadius * (1 + bassEnergy * 0.06);
        const sx = Math.cos(sat.angle) * r;
        const sz = Math.sin(sat.angle) * r;
        const sy = Math.sin(sat.angle * 1.5 + sat.orbitTilt) * r * 0.34;
        sat.mesh.position.set(sx, sy, sz);
        sat.halo.lookAt(camera.position);
      });

      // Gentle cosmic drift on concert particle nebula
      particles.rotation.y += dt * (0.03 + bassEnergy * 0.14);
      particles.rotation.x = Math.sin(elapsed * 0.2) * 0.08;
      particleMat.size = 0.048 + bassEnergy * 0.045;

      // Dynamic lighting breath
      voltLight.intensity = 15 + bassEnergy * 24;
      cyanLight.intensity = 13 + midEnergy * 20;

      renderer?.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      coreGeo.dispose();
      coreMat.dispose();
      wireGeo.dispose();
      wireMat.dispose();
      particleGeo.dispose();
      particleMat.dispose();
      ringMeshes.forEach((m) => {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      });
      if (radarSweepMesh) {
        radarSweepMesh.geometry.dispose();
        (radarSweepMesh.material as THREE.Material).dispose();
      }
      renderer?.dispose();
    };
  }, [mode]);

  return (
    <div
      ref={containerRef}
      aria-label={
        mode === "war-room"
          ? "Interactive 3D Spatial Radar Globe"
          : "Interactive 3D Sonic Stage Core"
      }
      className="fixed inset-0 z-0 overflow-hidden bg-[#07070A]"
    >
      <canvas
        ref={canvasRef}
        data-spatial-engine={fallback2d ? "canvas2d" : "webgl"}
        className="block h-full w-full touch-none select-none cursor-grab active:cursor-grabbing"
      />

      {/* Floating Spatial Hover Tag for 3D Satellites */}
      {hoveredNode && (
        <div
          style={{
            left: Math.min(
              typeof window !== "undefined" ? window.innerWidth - 220 : hoveredNode.x,
              hoveredNode.x + 16
            ),
            top: Math.max(70, hoveredNode.y - 44),
          }}
          className="glass-overlay-pill pointer-events-none fixed z-40 rounded-full px-3.5 py-1.5"
        >
          <div className="font-mono-tech text-[11px] font-bold uppercase tracking-wider text-[#D9FF00]">
            {hoveredNode.label}
          </div>
          {hoveredNode.sublabel && (
            <div className="text-[10px] text-[#F7F7F2]/80">
              {hoveredNode.sublabel}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
