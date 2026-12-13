"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { mountSolarPlugins } from "@/modules/lego/solar-host"; // @lego
import { SOLAR_PLANETS } from "@/lib/solar-system-config";
import {
  DEFAULT_VISUAL_CONFIG,
  cloneVisualConfig,
  mergeVisualConfig,
  type PartialVisualConfig,
  type SolarEngineHandle,
  type SolarPerfStats,
  type VisualConfig,
} from "@/lib/graphics-engine/visual-config";
import {
  DEFAULT_UNIVERSE_ID,
  PIXEL_RATIO_CAP,
  STAR_COUNT_BY_TIER,
  buildFallbackPlanetLod,
  createRadialRingGeometry,
  createSharedPlanetGeometryPool,
  disposeTextureBundle,
  getPlanetSpriteUrl,
  getSharedKtx2Loader,
  getUniverseFromManifest,
  loadPlanetTextureBundle,
  loadUniverseManifest,
  resolveInitialAutoTier,
  stepDownTier,
  type DynamicPlanetDescriptor,
  type EffectiveRenderMode,
  type LoadedPlanetTextures,
  type ManifestPlanetEntry,
  type ManifestUniverseEntry,
  type QualityPreference,
  type ResolvedLodTier,
} from "@/lib/universe-assets";

export interface SolarSystemNavProps {
  activePlanet: string | null;
  activeMoon: string | null;
  onSelectPlanet: (planet: string | null) => void;
  onSelectMoon: (planet: string, moon: string) => void;
  onStepBack?: () => void;
  audioElement?: HTMLMediaElement | null;
  audioActive?: boolean;
  /** Mutable ref holding live Audio Lab energy (0..1) so 60fps updates never re-render React */
  externalAudioEnergyRef?: React.MutableRefObject<number>;
  planetBadges?: Record<string, string | undefined>;
  moonBadges?: Record<string, string | undefined>;
  /** Pause 3D WebGL draws while full-screen 2D overlays (like PULSE FEED or MAP) are open */
  paused?: boolean;
  /** Quality selector mode (AUTO | HIGH | MEDIUM | LOW | 2D) */
  qualityPreference?: QualityPreference;
  /** Active universe ID in public/assets/universes/manifest.json */
  universeId?: string;
  /** Active universe metadata & descriptors */
  universeName?: string;
  starColor?: string;
  planets?: DynamicPlanetDescriptor[];
  manifestUniverse?: ManifestUniverseEntry | null;
  /** Visual camera warp pulse during universe switches */
  isWarping?: boolean;
  /** Imperative ref exposing applyVisualConfig(partial), getVisualConfig(), and getPerfStats() with zero React re-renders */
  engineRef?: React.MutableRefObject<SolarEngineHandle | null>;
  /** Callback when the effective LOD tier changes (including AUTO lag protection step-downs or 2D mode) */
  onEffectiveTierChange?: (
    tier: EffectiveRenderMode,
    autoSteppedDown?: boolean
  ) => void;
}

interface AudioRig {
  ctx: AudioContext;
  analyser: AnalyserNode;
  bins: Uint8Array<ArrayBuffer>;
}

const mediaAudioRigCache = new WeakMap<HTMLMediaElement, AudioRig>();

function ensureAudioRig(el: HTMLMediaElement): AudioRig | null {
  const existing = mediaAudioRigCache.get(el);
  if (existing) return existing;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.82;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const rig: AudioRig = {
      ctx,
      analyser,
      bins: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
    };
    mediaAudioRigCache.set(el, rig);
    return rig;
  } catch {
    return null;
  }
}

export function getDefaultCoreDescriptors(): DynamicPlanetDescriptor[] {
  const defaultMeta: Record<
    string,
    {
      importance: "primary" | "secondary" | "utility";
      bodyClass: "earth-like" | "gas-giant" | "dwarf";
      styleMode: "iss-realistic" | "hubble-vivid" | "balanced";
      hasClouds: boolean;
      hasRings: boolean;
      atmosphereColor: string;
      atmosphereDensity: number;
      seed: number;
      initialAngleRad: number;
    }
  > = {
    capture: {
      importance: "primary",
      bodyClass: "earth-like",
      styleMode: "iss-realistic",
      hasClouds: true,
      hasRings: false,
      atmosphereColor: "#5EB6FF",
      atmosphereDensity: 0.86,
      seed: 104729,
      initialAngleRad: (52 * Math.PI) / 180,
    },
    cinema: {
      importance: "secondary",
      bodyClass: "gas-giant",
      styleMode: "balanced",
      hasClouds: false,
      hasRings: true,
      atmosphereColor: "#F0BA82",
      atmosphereDensity: 0.66,
      seed: 381943,
      initialAngleRad: (204 * Math.PI) / 180,
    },
    "war-room": {
      importance: "utility",
      bodyClass: "dwarf",
      styleMode: "iss-realistic",
      hasClouds: false,
      hasRings: false,
      atmosphereColor: "#FF6A3D",
      atmosphereDensity: 0.18,
      seed: 774109,
      initialAngleRad: (274 * Math.PI) / 180,
    },
    feed: {
      importance: "primary",
      bodyClass: "gas-giant",
      styleMode: "hubble-vivid",
      hasClouds: false,
      hasRings: true,
      atmosphereColor: "#00E5FF",
      atmosphereDensity: 0.85,
      seed: 229417,
      initialAngleRad: (126 * Math.PI) / 180,
    },
  };

  return SOLAR_PLANETS.map((p) => {
    const m = defaultMeta[p.id] ?? defaultMeta.capture;
    return {
      id: p.id,
      universeId: DEFAULT_UNIVERSE_ID,
      code: p.code,
      label: p.label,
      subtitle: p.subtitle,
      route: p.id === "war-room" ? "/war-room" : `/?planet=${p.id}`,
      importance: m.importance,
      bodyClass: m.bodyClass,
      styleMode: m.styleMode,
      seed: m.seed,
      accent: p.accent,
      atmosphereColor: m.atmosphereColor,
      atmosphereDensity: m.atmosphereDensity,
      hasClouds: m.hasClouds,
      hasRings: m.hasRings,
      orbitRadius: p.orbitRadius,
      radius: p.radius,
      initialAngle: m.initialAngleRad,
      orbitSpeed: p.orbitSpeed,
      orbitTilt: p.orbitTilt,
      axialTilt: p.axialTilt,
      spriteUrl: getPlanetSpriteUrl(p.id, DEFAULT_UNIVERSE_ID),
      moons: p.moons.map((moon) => ({
        id: moon.id,
        planetId: p.id,
        label: moon.label,
        shortTag: moon.shortTag,
        subtitle: moon.subtitle,
        accent: moon.accent,
        orbitRadius: moon.orbitRadius,
        radius: moon.radius,
        angleOffset: moon.angleOffset,
        orbitSpeed: moon.orbitSpeed,
        inclination: moon.inclination,
      })),
    };
  });
}

// ============================================================================
// LIGHTWEIGHT FRESNEL ATMOSPHERIC RIM SHELL (ZERO NOISE — DISABLED ON LOW)
// ============================================================================

const FRESNEL_ATMOS_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRESNEL_ATMOS_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uStarPos;
uniform float uDensity;
uniform float uHover;
uniform float uFresnelIntensity;
uniform float uFresnelPower;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
void main() {
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uStarPos - vWorldPos);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), max(1.0, uFresnelPower));
  float sunPhase = smoothstep(-0.42, 0.48, dot(N, L)) * 0.76 + 0.28;
  float alpha = fresnel * sunPhase * uDensity * (uFresnelIntensity + uHover * 0.32);
  gl_FragColor = vec4(uColor * (1.28 + uHover * 0.25), clamp(alpha, 0.0, 0.92));
}
`;

// ============================================================================
// LIGHTWEIGHT PRE-BAKED CANVAS HELPERS (STAR SURFACE, CORONA, STARDUST & PMREM)
// ============================================================================

function createSpaceEnvMap(
  renderer: THREE.WebGLRenderer
): THREE.WebGLRenderTarget {
  const w = 128;
  const h = 64;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const phi = (v - 0.5) * Math.PI;
    const eq = Math.exp(-Math.pow(phi * 2.4, 2));
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const theta = u * Math.PI * 2;
      const sunLobe = Math.pow(
        Math.max(0, Math.cos(theta - 0.5) * Math.cos(phi)),
        3.5
      );
      const coolLobe = Math.pow(
        Math.max(0, Math.cos(theta - 3.6) * Math.cos(phi)),
        2.5
      );
      const idx = (y * w + x) * 4;
      data[idx] = Math.min(
        255,
        Math.round(34 + eq * 36 + sunLobe * 220 + coolLobe * 42)
      );
      data[idx + 1] = Math.min(
        255,
        Math.round(38 + eq * 42 + sunLobe * 204 + coolLobe * 98)
      );
      data[idx + 2] = Math.min(
        255,
        Math.round(52 + eq * 54 + sunLobe * 145 + coolLobe * 158)
      );
      data[idx + 3] = 255;
    }
  }
  const equirect = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.SRGBColorSpace;
  equirect.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();
  return rt;
}

/** Pre-baked warm incandescent solar photosphere granulation (zero per-frame noise). */
function createSolarSurfaceTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, "#FFE28A");
    grad.addColorStop(0.22, "#FFF5C4");
    grad.addColorStop(0.5, "#FFFCE6");
    grad.addColorStop(0.78, "#FFF3BD");
    grad.addColorStop(1.0, "#FFDC7A");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Deterministic warm solar granulation cells & convection filaments
    let s = 48271;
    const rand = () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
    for (let i = 0; i < 160; i++) {
      const x = rand() * w;
      const y = rand() * h;
      const r = 4 + rand() * 16;
      const isHot = rand() > 0.36;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      if (isHot) {
        g.addColorStop(0, "rgba(255, 254, 240, 0.55)");
        g.addColorStop(0.55, "rgba(255, 224, 120, 0.25)");
        g.addColorStop(1, "rgba(255, 200, 90, 0)");
      } else {
        g.addColorStop(0, "rgba(255, 146, 48, 0.34)");
        g.addColorStop(0.6, "rgba(242, 114, 34, 0.14)");
        g.addColorStop(1, "rgba(242, 114, 34, 0)");
      }
      ctx.fillStyle = g;
      // Wrap horizontally across longitude seam
      for (const ox of [-w, 0, w]) {
        ctx.beginPath();
        ctx.arc(x + ox, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft circular radial disc texture for golden stardust Points (no square pixels). */
function createSoftDiscTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const c = size / 2;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
    g.addColorStop(0.28, "rgba(255, 250, 225, 0.85)");
    g.addColorStop(0.62, "rgba(255, 224, 130, 0.25)");
    g.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createRadialGlowTexture(
  innerColor: string,
  midColor: string,
  outerColor: string
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const c = size / 2;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, innerColor);
    g.addColorStop(0.28, midColor);
    g.addColorStop(0.62, outerColor);
    g.addColorStop(1.0, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createOrbitLine(
  radius: number,
  colorHex: string,
  opacity: number,
  tilt: number
): THREE.LineLoop {
  const segments = 96;
  const positions = new Float32Array(segments * 3);
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    positions[i * 3] = Math.cos(t) * radius;
    positions[i * 3 + 1] = Math.sin(t) * radius * Math.sin(tilt);
    positions[i * 3 + 2] = Math.sin(t) * radius;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: new THREE.Color(colorHex),
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  return new THREE.LineLoop(geo, mat);
}

interface MoonInstanceRuntime {
  instanceIndex: number;
  id: string;
  planetId: string;
  orbitRadius: number;
  radius: number;
  angle: number;
  orbitSpeed: number;
  inclination: number;
  baseColor: THREE.Color;
  accentColor: THREE.Color;
  orbitLine: THREE.LineLoop;
  worldPos: THREE.Vector3;
  currentScale: number;
}

interface PlanetRuntime {
  id: string;
  importance: "primary" | "secondary" | "utility";
  bodyClass: "earth-like" | "gas-giant" | "dwarf";
  hasClouds: boolean;
  hasRings: boolean;
  orbitRadius: number;
  radius: number;
  angle: number;
  orbitSpeed: number;
  orbitTilt: number;
  axialTiltRad: number;
  atmosphereColor: string;
  atmosphereDensity: number;
  group: THREE.Group;
  surfaceMesh: THREE.Mesh;
  cloudMesh: THREE.Mesh | null;
  atmosMesh: THREE.Mesh;
  atmosUniforms: {
    uColor: { value: THREE.Color };
    uStarPos: { value: THREE.Vector3 };
    uDensity: { value: number };
    uHover: { value: number };
    uFresnelIntensity: { value: number };
    uFresnelPower: { value: number };
  };
  ringMesh: THREE.Mesh | null;
  baseOrbitColor: THREE.Color;
  orbitColor: THREE.Color;
  orbitOpacity: number;
  orbitVertexStart: number;
  orbitVertexCount: number;
  standardMat: THREE.MeshStandardMaterial;
  lambertMat: THREE.MeshLambertMaterial;
  cloudMat: THREE.MeshLambertMaterial | null;
  ringMat: THREE.MeshLambertMaterial | null;
  textures: LoadedPlanetTextures | null;
  loadedTier: ResolvedLodTier | null;
  hoverValue: number;
  moons: MoonInstanceRuntime[];
}

export function SolarSystemNav({
  activePlanet,
  activeMoon,
  onSelectPlanet,
  onSelectMoon,
  onStepBack,
  audioElement = null,
  audioActive = false,
  externalAudioEnergyRef,
  planetBadges,
  moonBadges,
  paused = false,
  qualityPreference = "auto",
  universeId = DEFAULT_UNIVERSE_ID,
  universeName = "ENCORECUT CORE",
  starColor = "#FFF4D6",
  planets,
  manifestUniverse = null,
  isWarping = false,
  engineRef,
  onEffectiveTierChange,
}: SolarSystemNavProps) {
  const defaultCore = useMemo(() => getDefaultCoreDescriptors(), []);
  const activePlanets =
    planets !== undefined
      ? planets
      : universeId === DEFAULT_UNIVERSE_ID
        ? defaultCore
        : [];

  const containerRef = useRef<HTMLDivElement | null>(null);
  const visualConfigRef = useRef<VisualConfig>(
    cloneVisualConfig(DEFAULT_VISUAL_CONFIG)
  );
  const is2DMode = qualityPreference === "2d";
  const [engineMode, setEngineMode] = useState<"webgl" | "canvas2d" | "2d">(
    () => (qualityPreference === "2d" ? "2d" : "webgl")
  );
  const [hoveredPlanetId, setHoveredPlanetId] = useState<string | null>(null);
  const [hoveredMoonId, setHoveredMoonId] = useState<string | null>(null);
  const [effectiveTierState, setEffectiveTierState] =
    useState<EffectiveRenderMode>(() =>
      qualityPreference === "2d"
        ? "2d"
        : qualityPreference === "auto"
          ? "high"
          : qualityPreference
    );

  const labelHoveredPlanetRef = useRef<string | null>(null);
  const labelHoveredMoonRef = useRef<string | null>(null);
  const starLabelRef = useRef<HTMLButtonElement | null>(null);
  const planetLabelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const moonLabelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const lastCanvasTouchNavMsRef = useRef<number>(0);

  // Imperative bridges so quality & universe switches never recreate the WebGLRenderer
  const applyQualityRef = useRef<((pref: QualityPreference) => void) | null>(
    null
  );
  const switchUniverseRef = useRef<
    | ((
        nextUniverseId: string,
        nextPlanets: DynamicPlanetDescriptor[],
        nextStarColor: string,
        nextManifestUniverse: ManifestUniverseEntry | null
      ) => void)
    | null
  >(null);

  const propsRef = useRef({
    activePlanet,
    activeMoon,
    onSelectPlanet,
    onSelectMoon,
    onStepBack,
    audioElement,
    audioActive,
    externalAudioEnergyRef,
    paused,
    qualityPreference,
    isWarping,
    onEffectiveTierChange,
    universeId,
    activePlanets,
    starColor,
    manifestUniverse,
  });

  useEffect(() => {
    propsRef.current = {
      activePlanet,
      activeMoon,
      onSelectPlanet,
      onSelectMoon,
      onStepBack,
      audioElement,
      audioActive,
      externalAudioEnergyRef,
      paused,
      qualityPreference,
      isWarping,
      onEffectiveTierChange,
      universeId,
      activePlanets,
      starColor,
      manifestUniverse,
    };
  }, [
    activePlanet,
    activeMoon,
    onSelectPlanet,
    onSelectMoon,
    onStepBack,
    audioElement,
    audioActive,
    externalAudioEnergyRef,
    paused,
    qualityPreference,
    isWarping,
    onEffectiveTierChange,
    universeId,
    activePlanets,
    starColor,
    manifestUniverse,
  ]);

  useEffect(() => {
    applyQualityRef.current?.(qualityPreference);
  }, [qualityPreference]);

  // Hot-swap universe geometry/materials/textures cleanly with immediate VRAM disposal
  const universeSignature = useMemo(
    () => `${universeId}:${activePlanets.map((p) => p.id).join(",")}`,
    [universeId, activePlanets]
  );

  useEffect(() => {
    setHoveredPlanetId(null);
    setHoveredMoonId(null);
    labelHoveredPlanetRef.current = null;
    labelHoveredMoonRef.current = null;
    switchUniverseRef.current?.(
      universeId,
      activePlanets,
      starColor,
      manifestUniverse
    );
  }, [universeSignature, universeId, activePlanets, starColor, manifestUniverse]);

  useEffect(() => {
    if (!audioElement || !audioActive) return;
    const rig = ensureAudioRig(audioElement);
    if (rig && rig.ctx.state === "suspended") {
      rig.ctx.resume().catch(() => {});
    }
  }, [audioElement, audioActive]);

  useEffect(() => {
    if (is2DMode) {
      setEngineMode("2d");
      setEffectiveTierState("2d");
      propsRef.current.onEffectiveTierChange?.("2d", false);
      if (engineRef) {
        engineRef.current = {
          applyVisualConfig: (partial: PartialVisualConfig) => {
            try {
              visualConfigRef.current = mergeVisualConfig(
                visualConfigRef.current,
                partial
              );
            } catch {
              // Ignore out-of-range imperative updates
            }
          },
          getVisualConfig: () => cloneVisualConfig(visualConfigRef.current),
          getPerfStats: (): SolarPerfStats => ({
            fps: 60,
            frameMs: 0,
            drawCalls: 0,
            tier: "2d",
            dpr: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
            textures: 0,
            geometries: 0,
          }),
        };
      }
      return () => {
        if (engineRef) engineRef.current = null;
      };
    }
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      renderer = null;
    }

    // Zero-WebGL 2D Fallback using pre-baked 256x256 planet sprites
    if (!renderer) {
      setEngineMode("canvas2d");
      setEffectiveTierState("2d");
      propsRef.current.onEffectiveTierChange?.("2d", false);
      const fallback = document.createElement("canvas");
      fallback.style.width = "100%";
      fallback.style.height = "100%";
      fallback.style.display = "block";
      fallback.setAttribute("data-spatial-engine", "canvas2d");
      fallback.setAttribute("data-solar-draw-calls", "0");
      container.innerHTML = "";
      container.appendChild(fallback);
      const ctx = fallback.getContext("2d");
      const sprites = new Map<string, HTMLImageElement>();
      let raf = 0;
      const draw2d = (t: number) => {
        if (document.hidden) {
          raf = 0;
          return;
        }
        const w = container.clientWidth || window.innerWidth;
        const h = container.clientHeight || window.innerHeight;
        if (fallback.width !== w || fallback.height !== h) {
          fallback.width = w;
          fallback.height = h;
        }
        if (ctx) {
          ctx.fillStyle = "#06070B";
          ctx.fillRect(0, 0, w, h);
          const cx = w * 0.5;
          const cy = h * 0.5;
          const minDim = Math.min(w, h);
          const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, minDim * 0.16);
          g.addColorStop(0, "#FFFCE8");
          g.addColorStop(0.4, "#FFD966");
          g.addColorStop(1, "rgba(255,140,42,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(cx, cy, minDim * 0.16, 0, Math.PI * 2);
          ctx.fill();
          const curPlanets = propsRef.current.activePlanets;
          curPlanets.forEach((p, idx) => {
            const rad = minDim * (0.16 + idx * 0.075);
            ctx.strokeStyle = `${p.accent}55`;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rad, rad * 0.55, 0, 0, Math.PI * 2);
            ctx.stroke();
            const ang = p.initialAngle + t * 0.00018 * (4 - Math.min(3, idx));
            const px = cx + Math.cos(ang) * rad;
            const py = cy + Math.sin(ang) * rad * 0.55;
            let img = sprites.get(p.spriteUrl);
            if (!img) {
              img = new Image();
              img.src = p.spriteUrl;
              sprites.set(p.spriteUrl, img);
            }
            const sz = (p.hasRings ? 66 : 44) + idx * 2;
            if (img.complete && img.naturalWidth > 0) {
              ctx.drawImage(img, px - sz * 0.5, py - sz * 0.5, sz, sz);
            } else {
              ctx.fillStyle = p.accent;
              ctx.beginPath();
              ctx.arc(px, py, 12 + idx * 2, 0, Math.PI * 2);
              ctx.fill();
            }
          });
        }
        raf = requestAnimationFrame(draw2d);
      };
      const onVis2d = () => {
        if (!document.hidden && !raf) raf = requestAnimationFrame(draw2d);
      };
      document.addEventListener("visibilitychange", onVis2d);
      raf = requestAnimationFrame(draw2d);
      return () => {
        document.removeEventListener("visibilitychange", onVis2d);
        cancelAnimationFrame(raf);
        fallback.remove();
      };
    }

    setEngineMode("webgl");
    getSharedKtx2Loader(renderer);

    let currentQualityPref: QualityPreference =
      propsRef.current.qualityPreference;
    let activeTier: ResolvedLodTier =
      currentQualityPref === "auto" || currentQualityPref === "2d"
        ? resolveInitialAutoTier()
        : currentQualityPref;
    setEffectiveTierState(activeTier);
    propsRef.current.onEffectiveTierChange?.(activeTier, false);

    const width = container.clientWidth || window.innerWidth;
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    const applyPixelRatio = (tier: ResolvedLodTier) => {
      if (!renderer) return;
      renderer.setPixelRatio(
        Math.min(window.devicePixelRatio || 1, PIXEL_RATIO_CAP[tier])
      );
    };

    const initVis = visualConfigRef.current;
    applyPixelRatio(activeTier);
    renderer.setSize(width, height);
    renderer.setClearColor(0x020205, 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = initVis.renderer.exposure;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.info.autoReset = false;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.setAttribute("data-spatial-engine", "webgl");
    renderer.domElement.setAttribute("data-solar-effective-tier", activeTier);
    renderer.domElement.setAttribute(
      "data-solar-universe",
      propsRef.current.universeId
    );
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(initVis.renderer.backgroundHex);
    const initialAspect = width / height;
    const camera = new THREE.PerspectiveCamera(
      initialAspect < 0.75 ? Math.min(68, initVis.camera.fov + 16) : initVis.camera.fov,
      initialAspect,
      0.1,
      420
    );
    camera.position.set(
      0,
      18.5,
      initialAspect < 0.75
        ? initVis.camera.overviewDistance * 2.08
        : initVis.camera.overviewDistance
    );

    const envRT = createSpaceEnvMap(renderer);
    scene.environment = activeTier === "low" ? null : envRT.texture;

    const starOrigin = new THREE.Vector3(0, 0, 0);
    // Strong zero-decay solar point light so outer planets stay radiant
    const sunLight = new THREE.PointLight(
      0xfff4d6,
      initVis.lighting.starLightIntensity,
      0,
      0
    );
    sunLight.position.copy(starOrigin);
    scene.add(sunLight);

    // Camera-aligned front fill light so planets between camera and star never crush to black silhouettes
    const fillLight = new THREE.DirectionalLight(
      0xeef5ff,
      initVis.lighting.frontFillIntensity
    );
    fillLight.position.set(0, 18, 38);
    scene.add(fillLight);

    // Balanced sky/ground hemisphere + gentle ambient lift for dark ocean & crater detail
    const hemiLight = new THREE.HemisphereLight(
      0xc2dcff,
      0x2a2d42,
      initVis.lighting.hemiIntensity
    );
    scene.add(hemiLight);

    const ambientLight = new THREE.AmbientLight(
      0xdce6ff,
      initVis.lighting.ambientIntensity
    );
    scene.add(ambientLight);

    // Half-resolution selective bloom pipeline (ACTIVE ON HIGH TIER ONLY — disposed cleanly on MEDIUM/LOW)
    let bloomTarget: THREE.WebGLRenderTarget | null = null;
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    let outputPass: OutputPass | null = null;
    let lastBloomPr = 0;

    const disposeBloomPipeline = () => {
      lastBloomPr = 0;
      if (bloomPass) {
        try {
          bloomPass.dispose();
        } catch {
          // Ignore double-dispose
        }
        bloomPass = null;
      }
      if (outputPass) {
        try {
          outputPass.dispose();
        } catch {
          // Ignore double-dispose
        }
        outputPass = null;
      }
      if (composer) {
        try {
          composer.dispose();
        } catch {
          // Ignore double-dispose
        }
        composer = null;
      }
      if (bloomTarget) {
        try {
          bloomTarget.dispose();
        } catch {
          // Ignore double-dispose
        }
        bloomTarget = null;
      }
    };

    const syncBloomPipeline = (tier: ResolvedLodTier) => {
      if (!renderer) return;
      const cw = container.clientWidth || window.innerWidth;
      const ch = Math.max(1, container.clientHeight || window.innerHeight);
      const pr = Math.min(window.devicePixelRatio || 1, PIXEL_RATIO_CAP[tier]);

      if (tier !== "high" || !visualConfigRef.current.renderer.bloomEnabled) {
        disposeBloomPipeline();
        return;
      }

      const bCfg = visualConfigRef.current.renderer;
      if (!composer || !bloomPass || !bloomTarget) {
        bloomTarget = new THREE.WebGLRenderTarget(
          Math.max(1, Math.floor(cw * pr)),
          Math.max(1, Math.floor(ch * pr)),
          {
            type: THREE.HalfFloatType,
            samples: 0,
          }
        );
        // Set size before pixelRatio (and rely on renderer's active pixelRatio) so EffectComposer
        // never multiplies bloomTarget's already-scaled dimensions by pr twice.
        composer = new EffectComposer(renderer, bloomTarget);
        composer.setSize(cw, ch);
        if (Math.abs(renderer.getPixelRatio() - pr) > 1e-3) {
          composer.setPixelRatio(pr);
        }
        lastBloomPr = pr;
        const renderPass = new RenderPass(scene, camera);
        bloomPass = new UnrealBloomPass(
          new THREE.Vector2(
            Math.max(1, Math.floor(cw * 0.5)),
            Math.max(1, Math.floor(ch * 0.5))
          ),
          bCfg.bloomStrength,
          bCfg.bloomRadius,
          bCfg.bloomThreshold
        );
        // Limit to 3 half-res blur mips (saves 4 draw calls while keeping radiant core halo)
        bloomPass.nMips = 3;
        outputPass = new OutputPass();
        composer.addPass(renderPass);
        composer.addPass(bloomPass);
        composer.addPass(outputPass);
        bloomPass.setSize(
          Math.max(1, Math.floor(cw * 0.5)),
          Math.max(1, Math.floor(ch * 0.5))
        );
      } else {
        composer.setSize(cw, ch);
        if (Math.abs(lastBloomPr - pr) > 1e-3) {
          composer.setPixelRatio(pr);
          lastBloomPr = pr;
        }
        bloomPass.setSize(
          Math.max(1, Math.floor(cw * 0.5)),
          Math.max(1, Math.floor(ch * 0.5))
        );
        bloomPass.strength = bCfg.bloomStrength;
        bloomPass.radius = bCfg.bloomRadius;
        bloomPass.threshold = bCfg.bloomThreshold;
      }
    };

    syncBloomPipeline(activeTier);

    // Persistent shared GPU assets (reused across all universes with zero leak)
    const persistentDisposables: Array<{ dispose: () => void }> = [envRT];
    const geoPool = createSharedPlanetGeometryPool();
    const sharedRingGeo = createRadialRingGeometry(1.32, 2.26, 96);
    const sharedMoonGeo = new THREE.SphereGeometry(1, 20, 20);
    const sharedMoonStdMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.08,
      envMapIntensity: 0.7,
    });
    const sharedMoonLowMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    persistentDisposables.push(
      geoPool,
      sharedRingGeo,
      sharedMoonGeo,
      sharedMoonStdMat,
      sharedMoonLowMat
    );

    // 1. Background Starfield via single InstancedMesh
    const maxStars = STAR_COUNT_BY_TIER.high;
    const starGeo = new THREE.IcosahedronGeometry(0.22, 0);
    const starMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const starInstanced = new THREE.InstancedMesh(starGeo, starMat, maxStars);
    starInstanced.frustumCulled = false;
    const starPalette = [
      new THREE.Color("#F7F7F2"),
      new THREE.Color("#CFE2FF"),
      new THREE.Color("#FFE9C2"),
      new THREE.Color("#8BEBFF"),
      new THREE.Color("#E8FF7A"),
    ];
    const tmpObj = new THREE.Object3D();
    const tmpCol = new THREE.Color();
    let starSeed = 133791;
    const nextRand = () => {
      starSeed = (starSeed * 1664525 + 1013904223) >>> 0;
      return starSeed / 4294967296;
    };
    for (let i = 0; i < maxStars; i++) {
      // Keep entire starfield shell outside max portrait/zoom-out camera radius (~122)
      const r = 130 + nextRand() * 120;
      const theta = nextRand() * Math.PI * 2;
      const phi = Math.acos(2 * nextRand() - 1);
      tmpObj.position.set(
        r * Math.sin(phi) * Math.cos(theta),
        r * Math.cos(phi),
        r * Math.sin(phi) * Math.sin(theta)
      );
      tmpObj.scale.setScalar(0.45 + Math.pow(nextRand(), 2.2) * 2.1);
      tmpObj.updateMatrix();
      starInstanced.setMatrixAt(i, tmpObj.matrix);

      const roll = nextRand();
      const base =
        roll < 0.6
          ? starPalette[0]
          : roll < 0.8
            ? starPalette[1]
            : roll < 0.92
              ? starPalette[2]
              : roll < 0.97
                ? starPalette[3]
                : starPalette[4];
      tmpCol.copy(base).multiplyScalar(0.48 + nextRand() * 0.52);
      starInstanced.setColorAt(i, tmpCol);
    }
    starInstanced.instanceMatrix.needsUpdate = true;
    if (starInstanced.instanceColor) starInstanced.instanceColor.needsUpdate = true;
    starInstanced.count = STAR_COUNT_BY_TIER[activeTier];
    scene.add(starInstanced);
    persistentDisposables.push(starGeo, starMat, starInstanced);

    // 2. Radiant ENCORECUT CORE Star (incandescent solar surface + two golden glow sprites + swirling stardust)
    const sunSurfaceTex = createSolarSurfaceTexture();
    const sunGeo = new THREE.SphereGeometry(2.12, 40, 40);
    const sunMat = new THREE.MeshBasicMaterial({
      map: sunSurfaceTex,
      color: new THREE.Color(propsRef.current.starColor || "#FFF5D6").multiplyScalar(
        initVis.star.coreBrightness
      ),
      toneMapped: true,
    });
    const sunMesh = new THREE.Mesh(sunGeo, sunMat);
    sunMesh.userData = { kind: "star" };
    scene.add(sunMesh);
    const legoSolar = mountSolarPlugins({ scene, camera, container, getActivePlanet: () => propsRef.current.activePlanet, getActiveMoon: () => propsRef.current.activeMoon }); // @lego
    persistentDisposables.push(sunSurfaceTex, sunGeo, sunMat);

    // Tight hot core glow (#FFF7D6 -> #FFD966)
    const innerGlowTex = createRadialGlowTexture(
      "rgba(255, 247, 214, 1.0)",
      "rgba(255, 217, 102, 0.56)",
      "rgba(255, 146, 48, 0.14)"
    );
    const innerGlowMat = new THREE.SpriteMaterial({
      map: innerGlowTex,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      opacity: 0.96,
    });
    const innerCoronaSprite = new THREE.Sprite(innerGlowMat);
    innerCoronaSprite.scale.set(9.8, 9.8, 1);
    scene.add(innerCoronaSprite);

    // Wide soft golden atmospheric wash matching bdf076f radiance
    const outerGlowTex = createRadialGlowTexture(
      "rgba(255, 232, 152, 0.44)",
      "rgba(255, 198, 92, 0.18)",
      "rgba(255, 112, 36, 0.04)"
    );
    const outerGlowMat = new THREE.SpriteMaterial({
      map: outerGlowTex,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      opacity: 0.84,
    });
    const outerCoronaSprite = new THREE.Sprite(outerGlowMat);
    outerCoronaSprite.scale.set(18.6, 18.6, 1);
    scene.add(outerCoronaSprite);
    persistentDisposables.push(
      innerGlowTex,
      innerGlowMat,
      outerGlowTex,
      outerGlowMat
    );

    // Swirling Golden Stardust Cloud around ENCORECUT CORE (single batched Points draw call; halved on mobile)
    const maxWindCount = 240;
    const windPositions = new Float32Array(maxWindCount * 3);
    const windColors = new Float32Array(maxWindCount * 3);
    const windDirs: Array<{ dir: THREE.Vector3; speed: number; radius: number }> =
      [];
    const dustGold = new THREE.Color("#FFE499");
    const dustWarm = new THREE.Color("#FFD966");
    const dustVolt = new THREE.Color("#D9FF00");
    const dustCream = new THREE.Color("#FFF7D6");
    for (let i = 0; i < maxWindCount; i++) {
      const theta = nextRand() * Math.PI * 2;
      const phi = (nextRand() - 0.5) * 0.9;
      const dir = new THREE.Vector3(
        Math.cos(theta) * Math.cos(phi),
        Math.sin(phi),
        Math.sin(theta) * Math.cos(phi)
      ).normalize();
      const radius = 2.35 + nextRand() * 6.2;
      windDirs.push({ dir, speed: 0.48 + nextRand() * 0.78, radius });
      windPositions[i * 3] = dir.x * radius;
      windPositions[i * 3 + 1] = dir.y * radius;
      windPositions[i * 3 + 2] = dir.z * radius;
      const c =
        i % 5 === 0
          ? dustVolt
          : i % 3 === 0
            ? dustCream
            : i % 2 === 0
              ? dustGold
              : dustWarm;
      const lum = 0.65 + nextRand() * 0.45;
      windColors[i * 3] = c.r * lum;
      windColors[i * 3 + 1] = c.g * lum;
      windColors[i * 3 + 2] = c.b * lum;
    }
    const windGeo = new THREE.BufferGeometry();
    windGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(windPositions, 3)
    );
    windGeo.setAttribute("color", new THREE.BufferAttribute(windColors, 3));
    const stardustDiscTex = createSoftDiscTexture();
    const windMat = new THREE.PointsMaterial({
      map: stardustDiscTex,
      size: 0.42,
      vertexColors: true,
      transparent: true,
      opacity: initVis.star.dustBrightness,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const solarWind = new THREE.Points(windGeo, windMat);
    solarWind.frustumCulled = false;
    const resolveWindCount = (tier: ResolvedLodTier, vw: number) => {
      const mobileFactor = vw < 820 ? 0.5 : 1.0;
      const base = tier === "high" ? 240 : tier === "medium" ? 140 : 84;
      const scaled = Math.round(
        base * mobileFactor * visualConfigRef.current.star.dustCountScale
      );
      return Math.max(0, Math.min(maxWindCount, scaled));
    };
    let activeWindCount = resolveWindCount(activeTier, width);
    windGeo.setDrawRange(0, activeWindCount);
    scene.add(solarWind);
    persistentDisposables.push(windGeo, windMat, stardustDiscTex);

    // ============================================================================
    // HOT-SWAPPABLE PER-UNIVERSE ROOT WITH IMMEDIATE VRAM CLEANUP
    // ============================================================================

    let disposed = false;
    let streamGeneration = 0;
    let mountedUniverseId = propsRef.current.universeId;
    let universeGroup: THREE.Group | null = null;
    let universeDisposables: Array<{ dispose: () => void }> = [];
    let planetRuntimes: PlanetRuntime[] = [];
    let moonInstanced: THREE.InstancedMesh | null = null;
    let moonIndexLookup: MoonInstanceRuntime[] = [];
    let planetDirectMeshes: THREE.Object3D[] = [];
    let orbitHitMeshes: THREE.Object3D[] = [];
    let batchedOrbitLines: THREE.LineSegments | null = null;
    let batchedOrbitColorAttr: THREE.BufferAttribute | null = null;
    let manifestPlanetsById = new Map<string, ManifestPlanetEntry>();

    const moonDummy = new THREE.Object3D();

    const disposeCurrentUniverse = () => {
      streamGeneration++;
      for (const pr of planetRuntimes) {
        disposeTextureBundle(pr.textures);
        pr.textures = null;
        pr.loadedTier = null;
      }
      for (const d of universeDisposables) {
        try {
          d.dispose();
        } catch {
          // Ignore double-dispose
        }
      }
      universeDisposables = [];
      if (universeGroup) {
        scene.remove(universeGroup);
        universeGroup = null;
      }
      planetRuntimes = [];
      moonInstanced = null;
      moonIndexLookup = [];
      planetDirectMeshes = [];
      orbitHitMeshes = [];
      batchedOrbitLines = null;
      batchedOrbitColorAttr = null;
      manifestPlanetsById = new Map();
    };

    const applyBundleToPlanet = (
      pr: PlanetRuntime,
      bundle: LoadedPlanetTextures,
      tier: ResolvedLodTier
    ) => {
      const prev = pr.textures;
      pr.textures = bundle;
      pr.loadedTier = bundle.tier;

      pr.lambertMat.map = bundle.albedo;
      pr.lambertMat.needsUpdate = true;

      pr.standardMat.map = bundle.albedo;
      pr.standardMat.normalMap = bundle.normal;
      pr.standardMat.aoMap = bundle.orm;
      pr.standardMat.roughnessMap = bundle.orm;
      pr.standardMat.needsUpdate = true;

      if (pr.cloudMesh && pr.cloudMat) {
        pr.cloudMat.map = bundle.clouds;
        pr.cloudMat.needsUpdate = true;
        pr.cloudMesh.visible = tier !== "low" && Boolean(bundle.clouds);
      }

      if (pr.ringMesh && pr.ringMat) {
        pr.ringMat.map = bundle.rings;
        pr.ringMat.needsUpdate = true;
        pr.ringMesh.visible = Boolean(bundle.rings);
      }

      if (prev && prev !== bundle) {
        disposeTextureBundle(prev);
      }
    };

    const applyTierGeometryAndMaterials = (tier: ResolvedLodTier) => {
      applyPixelRatio(tier);
      syncBloomPipeline(tier);
      if (renderer) {
        renderer.domElement.setAttribute("data-solar-effective-tier", tier);
      }
      scene.environment = tier === "low" ? null : envRT.texture;
      starInstanced.count = STAR_COUNT_BY_TIER[tier];
      activeWindCount = resolveWindCount(
        tier,
        container.clientWidth || window.innerWidth
      );
      windGeo.setDrawRange(0, activeWindCount);
      if (moonInstanced) {
        moonInstanced.material =
          tier === "low" ? sharedMoonLowMat : sharedMoonStdMat;
      }

      for (const pr of planetRuntimes) {
        pr.surfaceMesh.geometry = geoPool.surface[tier];
        pr.surfaceMesh.material =
          tier === "low" ? pr.lambertMat : pr.standardMat;
        if (pr.cloudMesh) {
          pr.cloudMesh.geometry = geoPool.clouds[tier];
          pr.cloudMesh.visible =
            tier !== "low" && Boolean(pr.textures?.clouds);
        }
        pr.atmosMesh.geometry = geoPool.atmosphere[tier];
        pr.atmosMesh.visible = tier !== "low" && pr.atmosphereDensity > 0.22;
      }
    };

    const loadTierForPlanet = async (
      pr: PlanetRuntime,
      uId: string,
      tier: ResolvedLodTier,
      gen: number
    ) => {
      if (disposed || !renderer || gen !== streamGeneration) return;
      if (pr.loadedTier === tier && pr.textures) return;

      const manifestEntry = manifestPlanetsById.get(pr.id);
      const lod =
        manifestEntry?.lods?.[tier] ??
        buildFallbackPlanetLod(uId, pr.id, tier, pr.hasClouds, pr.hasRings);

      const bundle = await loadPlanetTextureBundle(lod, tier, renderer, {
        includeClouds: pr.hasClouds,
        includeRings: pr.hasRings,
      });

      if (!bundle) return;
      if (disposed || gen !== streamGeneration) {
        disposeTextureBundle(bundle);
        return;
      }

      applyBundleToPlanet(pr, bundle, activeTier);
    };

    const streamPlanetsForTier = async (
      uId: string,
      targetTier: ResolvedLodTier
    ) => {
      const gen = ++streamGeneration;

      if (manifestPlanetsById.size === 0) {
        const manifest = await loadUniverseManifest();
        if (disposed || gen !== streamGeneration) return;
        const u = getUniverseFromManifest(manifest, uId);
        if (u) {
          manifestPlanetsById = new Map(u.planets.map((p) => [p.id, p]));
          for (const pr of planetRuntimes) {
            const mp = manifestPlanetsById.get(pr.id);
            if (mp) {
              pr.importance = mp.importance;
              pr.atmosphereColor = mp.atmosphereColor;
              pr.atmosphereDensity = mp.atmosphereDensity;
              pr.atmosUniforms.uColor.value.set(mp.atmosphereColor);
              pr.atmosUniforms.uDensity.value = mp.atmosphereDensity;
              pr.atmosMesh.visible =
                activeTier !== "low" && mp.atmosphereDensity > 0.22;
            }
          }
        }
      }

      const needsBootstrap = planetRuntimes.filter((pr) => !pr.textures);
      if (needsBootstrap.length > 0) {
        await Promise.all(
          needsBootstrap.map((pr) => loadTierForPlanet(pr, uId, "low", gen))
        );
      }
      if (disposed || gen !== streamGeneration) return;

      if (targetTier === "low") {
        await Promise.all(
          planetRuntimes.map((pr) => loadTierForPlanet(pr, uId, "low", gen))
        );
        return;
      }

      const focusedId = propsRef.current.activePlanet;
      const priorityRank = (pr: PlanetRuntime) => {
        if (pr.id === focusedId) return 0;
        if (pr.importance === "primary") return 1;
        if (pr.importance === "secondary") return 2;
        return 3;
      };
      const ordered = [...planetRuntimes].sort(
        (a, b) => priorityRank(a) - priorityRank(b)
      );

      for (const pr of ordered) {
        if (disposed || gen !== streamGeneration) return;
        await loadTierForPlanet(pr, uId, targetTier, gen);
      }
    };

    const mountUniverse = (
      uId: string,
      descriptors: DynamicPlanetDescriptor[],
      nextStarHex: string,
      manifestU: ManifestUniverseEntry | null
    ) => {
      disposeCurrentUniverse();
      mountedUniverseId = uId;
      sunMat.color
        .set(nextStarHex || "#FFF5D6")
        .multiplyScalar(visualConfigRef.current.star.coreBrightness);
      sunLight.color.set(nextStarHex || "#FFF4D6");
      if (renderer) {
        renderer.domElement.setAttribute("data-solar-universe", uId);
      }

      const root = new THREE.Group();
      scene.add(root);
      universeGroup = root;

      if (manifestU) {
        manifestPlanetsById = new Map(manifestU.planets.map((p) => [p.id, p]));
      }

      const totalMoons = descriptors.reduce((acc, p) => acc + p.moons.length, 0);
      if (totalMoons > 0) {
        const inst = new THREE.InstancedMesh(
          sharedMoonGeo,
          activeTier === "low" ? sharedMoonLowMat : sharedMoonStdMat,
          totalMoons
        );
        inst.frustumCulled = false;
        root.add(inst);
        moonInstanced = inst;
        universeDisposables.push(inst);
      }

      let moonCursor = 0;

      const orbitRingPalette = [
        "#FFD966",
        "#D9FF00",
        "#00E5FF",
        "#FF4D1C",
        "#00E5FF",
      ];
      // Batch all planet concentric orbital rings into 1 single LineSegments draw call
      const ringSegs = 96;
      const vertsPerRing = ringSegs * 2;
      const totalOrbitVerts = descriptors.length * vertsPerRing;
      const batchedPositions = new Float32Array(totalOrbitVerts * 3);
      const batchedColors = new Float32Array(totalOrbitVerts * 3);
      if (descriptors.length > 0) {
        const batchedGeo = new THREE.BufferGeometry();
        batchedGeo.setAttribute(
          "position",
          new THREE.BufferAttribute(batchedPositions, 3)
        );
        const colAttr = new THREE.BufferAttribute(batchedColors, 3);
        batchedGeo.setAttribute("color", colAttr);
        const batchedMat = new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 1.0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const segLines = new THREE.LineSegments(batchedGeo, batchedMat);
        segLines.frustumCulled = false;
        root.add(segLines);
        batchedOrbitLines = segLines;
        batchedOrbitColorAttr = colAttr;
        universeDisposables.push(batchedGeo, batchedMat);
      }
      let orbitIdx = 0;
      const vCfg = visualConfigRef.current;

      for (const cfg of descriptors) {
        const pOverride = vCfg.planets.perPlanetOverrides[cfg.id];
        const ringColorHex =
          pOverride?.accentColor ||
          cfg.accent ||
          orbitRingPalette[orbitIdx % orbitRingPalette.length];
        const baseOrbitColor = new THREE.Color(
          cfg.accent || orbitRingPalette[orbitIdx % orbitRingPalette.length]
        );
        const orbitColor = new THREE.Color(ringColorHex);
        const initialOrbitOpacity = vCfg.planets.orbitRingOpacity;
        const orbitVertexStart = orbitIdx * vertsPerRing;
        for (let s = 0; s < ringSegs; s++) {
          const t0 = (s / ringSegs) * Math.PI * 2;
          const t1 = ((s + 1) / ringSegs) * Math.PI * 2;
          const v0 = orbitVertexStart + s * 2;
          const v1 = v0 + 1;
          batchedPositions[v0 * 3] = Math.cos(t0) * cfg.orbitRadius;
          batchedPositions[v0 * 3 + 1] =
            Math.sin(t0) * cfg.orbitRadius * Math.sin(cfg.orbitTilt);
          batchedPositions[v0 * 3 + 2] = Math.sin(t0) * cfg.orbitRadius;
          batchedPositions[v1 * 3] = Math.cos(t1) * cfg.orbitRadius;
          batchedPositions[v1 * 3 + 1] =
            Math.sin(t1) * cfg.orbitRadius * Math.sin(cfg.orbitTilt);
          batchedPositions[v1 * 3 + 2] = Math.sin(t1) * cfg.orbitRadius;

          const cr = orbitColor.r * initialOrbitOpacity;
          const cg = orbitColor.g * initialOrbitOpacity;
          const cb = orbitColor.b * initialOrbitOpacity;
          batchedColors[v0 * 3] = cr;
          batchedColors[v0 * 3 + 1] = cg;
          batchedColors[v0 * 3 + 2] = cb;
          batchedColors[v1 * 3] = cr;
          batchedColors[v1 * 3 + 1] = cg;
          batchedColors[v1 * 3 + 2] = cb;
        }
        orbitIdx++;

        const orbitHitGeo = new THREE.TorusGeometry(cfg.orbitRadius, 0.24, 8, 72);
        const orbitHitMat = new THREE.MeshBasicMaterial({ visible: false });
        const orbitHitMesh = new THREE.Mesh(orbitHitGeo, orbitHitMat);
        orbitHitMesh.rotation.x = Math.PI / 2 + cfg.orbitTilt;
        orbitHitMesh.userData = { kind: "planet", planetId: cfg.id };
        root.add(orbitHitMesh);
        orbitHitMeshes.push(orbitHitMesh);
        universeDisposables.push(orbitHitGeo, orbitHitMat);

        const group = new THREE.Group();
        root.add(group);

        const normalStrength =
          cfg.bodyClass === "dwarf"
            ? 1.1
            : cfg.bodyClass === "earth-like"
              ? 0.68
              : 0.28;

        const standardMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.94,
          metalness: cfg.bodyClass === "earth-like" ? 0.08 : 0.03,
          normalScale: new THREE.Vector2(normalStrength, normalStrength),
          aoMapIntensity: 0.62,
          envMapIntensity:
            (cfg.bodyClass === "earth-like" ? 1.25 : 0.72) *
            vCfg.lighting.envMapIntensity,
        });

        const lambertMat = new THREE.MeshLambertMaterial({
          color: 0xffffff,
          emissive: new THREE.Color(0x111520),
          emissiveIntensity: 0.35,
        });

        const planetScale =
          cfg.radius * vCfg.planets.globalScale * (pOverride?.scale ?? 1.0);
        const surfaceMesh = new THREE.Mesh(
          geoPool.surface[activeTier],
          activeTier === "low" ? lambertMat : standardMat
        );
        surfaceMesh.scale.setScalar(planetScale);
        surfaceMesh.rotation.z = cfg.axialTilt;
        surfaceMesh.userData = { kind: "planet", planetId: cfg.id };
        group.add(surfaceMesh);
        planetDirectMeshes.push(surfaceMesh);
        universeDisposables.push(standardMat, lambertMat);

        let cloudMesh: THREE.Mesh | null = null;
        let cloudMat: THREE.MeshLambertMaterial | null = null;
        if (cfg.hasClouds) {
          cloudMat = new THREE.MeshLambertMaterial({
            color: 0xffffff,
            emissive: new THREE.Color(0x1b2434),
            emissiveIntensity: 0.32,
            transparent: true,
            opacity: 0.94,
            depthWrite: false,
          });
          cloudMesh = new THREE.Mesh(geoPool.clouds[activeTier], cloudMat);
          cloudMesh.scale.setScalar(planetScale);
          cloudMesh.rotation.z = cfg.axialTilt;
          cloudMesh.visible = false;
          group.add(cloudMesh);
          universeDisposables.push(cloudMat);
        }

        const atmosUniforms = {
          uColor: {
            value: new THREE.Color(
              pOverride?.atmosphereColor || cfg.atmosphereColor
            ),
          },
          uStarPos: { value: starOrigin },
          uDensity: { value: cfg.atmosphereDensity },
          uHover: { value: 0 },
          uFresnelIntensity: {
            value: pOverride?.fresnelIntensity ?? vCfg.planets.fresnelIntensity,
          },
          uFresnelPower: { value: vCfg.planets.fresnelPower },
        };
        const atmosMat = new THREE.ShaderMaterial({
          vertexShader: FRESNEL_ATMOS_VERT,
          fragmentShader: FRESNEL_ATMOS_FRAG,
          uniforms: atmosUniforms,
          blending: THREE.AdditiveBlending,
          transparent: true,
          depthWrite: false,
        });
        const atmosMesh = new THREE.Mesh(
          geoPool.atmosphere[activeTier],
          atmosMat
        );
        atmosMesh.scale.setScalar(planetScale);
        atmosMesh.visible = activeTier !== "low" && cfg.atmosphereDensity > 0.22;
        group.add(atmosMesh);
        universeDisposables.push(atmosMat);

        let ringMesh: THREE.Mesh | null = null;
        let ringMat: THREE.MeshLambertMaterial | null = null;
        if (cfg.hasRings) {
          ringMat = new THREE.MeshLambertMaterial({
            color: 0xffffff,
            emissive: new THREE.Color(0x3a322c),
            emissiveIntensity:
              pOverride?.ringBrightness ?? vCfg.planets.ringBrightness,
            transparent: true,
            opacity: 0.96,
            side: THREE.DoubleSide,
            depthWrite: false,
            alphaTest: 0.01,
          });
          ringMesh = new THREE.Mesh(sharedRingGeo, ringMat);
          ringMesh.scale.setScalar(planetScale);
          ringMesh.rotation.x = Math.PI * 0.5 - 0.34;
          ringMesh.rotation.z = cfg.axialTilt;
          ringMesh.visible = false;
          ringMesh.userData = { kind: "planet", planetId: cfg.id };
          group.add(ringMesh);
          planetDirectMeshes.push(ringMesh);
          universeDisposables.push(ringMat);
        }

        const moons: MoonInstanceRuntime[] = [];
        for (const mCfg of cfg.moons) {
          const mOrbitLine = createOrbitLine(
            mCfg.orbitRadius,
            mCfg.accent,
            0.0,
            mCfg.inclination
          );
          mOrbitLine.visible = false;
          group.add(mOrbitLine);
          universeDisposables.push(
            mOrbitLine.geometry,
            mOrbitLine.material as THREE.Material
          );

          const mr: MoonInstanceRuntime = {
            instanceIndex: moonCursor++,
            id: mCfg.id,
            planetId: cfg.id,
            orbitRadius: mCfg.orbitRadius,
            radius: mCfg.radius,
            angle: mCfg.angleOffset,
            orbitSpeed: mCfg.orbitSpeed,
            inclination: mCfg.inclination,
            baseColor: new THREE.Color("#A8B2C2").lerp(
              new THREE.Color(mCfg.accent),
              0.35
            ),
            accentColor: new THREE.Color(mCfg.accent),
            orbitLine: mOrbitLine,
            worldPos: new THREE.Vector3(),
            currentScale: mCfg.radius * 0.72,
          };
          moons.push(mr);
          moonIndexLookup[mr.instanceIndex] = mr;
          moonInstanced?.setColorAt(mr.instanceIndex, mr.baseColor);
        }

        group.position.set(
          Math.cos(cfg.initialAngle) * cfg.orbitRadius,
          Math.sin(cfg.initialAngle) * cfg.orbitRadius * Math.sin(cfg.orbitTilt),
          Math.sin(cfg.initialAngle) * cfg.orbitRadius
        );

        planetRuntimes.push({
          id: cfg.id,
          importance: cfg.importance,
          bodyClass: cfg.bodyClass,
          hasClouds: cfg.hasClouds,
          hasRings: cfg.hasRings,
          orbitRadius: cfg.orbitRadius,
          radius: cfg.radius,
          angle: cfg.initialAngle,
          orbitSpeed: cfg.orbitSpeed,
          orbitTilt: cfg.orbitTilt,
          axialTiltRad: cfg.axialTilt,
          atmosphereColor: cfg.atmosphereColor,
          atmosphereDensity: cfg.atmosphereDensity,
          group,
          surfaceMesh,
          cloudMesh,
          atmosMesh,
          atmosUniforms,
          ringMesh,
          baseOrbitColor,
          orbitColor,
          orbitOpacity: initialOrbitOpacity,
          orbitVertexStart,
          orbitVertexCount: vertsPerRing,
          standardMat,
          lambertMat,
          cloudMat,
          ringMat,
          textures: null,
          loadedTier: null,
          hoverValue: 0,
          moons,
        });
      }

      if (moonInstanced) {
        for (const pr of planetRuntimes) {
          for (const mr of pr.moons) {
            mr.worldPos.set(
              pr.group.position.x + Math.cos(mr.angle) * mr.orbitRadius,
              pr.group.position.y +
                Math.sin(mr.angle) * mr.orbitRadius * Math.sin(mr.inclination),
              pr.group.position.z + Math.sin(mr.angle) * mr.orbitRadius
            );
            moonDummy.position.copy(mr.worldPos);
            moonDummy.scale.setScalar(mr.currentScale);
            moonDummy.rotation.set(0, 0, 0);
            moonDummy.updateMatrix();
            moonInstanced.setMatrixAt(mr.instanceIndex, moonDummy.matrix);
          }
        }
        moonInstanced.instanceMatrix.needsUpdate = true;
        if (moonInstanced.instanceColor) {
          moonInstanced.instanceColor.needsUpdate = true;
        }
      }

      applyTierGeometryAndMaterials(activeTier);
      void streamPlanetsForTier(uId, activeTier);
    };

    const setEffectiveTier = (
      nextTier: ResolvedLodTier,
      autoSteppedDown = false
    ) => {
      if (nextTier === activeTier && !autoSteppedDown) return;
      activeTier = nextTier;
      setEffectiveTierState(nextTier);
      applyTierGeometryAndMaterials(nextTier);
      propsRef.current.onEffectiveTierChange?.(nextTier, autoSteppedDown);
      void streamPlanetsForTier(mountedUniverseId, nextTier);
    };

    applyQualityRef.current = (pref: QualityPreference) => {
      if (pref === "2d") return;
      currentQualityPref = pref;
      lowFpsAccumMs = 0;
      const desired = pref === "auto" ? resolveInitialAutoTier() : pref;
      if (desired !== activeTier) {
        setEffectiveTier(desired, false);
      }
    };

    switchUniverseRef.current = (
      nextUniverseId,
      nextPlanets,
      nextStarColor,
      nextManifestUniverse
    ) => {
      sizeCacheDirty = true;
      currentHoveredPlanet = null;
      currentHoveredMoon = null;
      mountUniverse(
        nextUniverseId,
        nextPlanets,
        nextStarColor,
        nextManifestUniverse
      );
    };

    // Mount initial universe
    mountUniverse(
      propsRef.current.universeId,
      propsRef.current.activePlanets,
      propsRef.current.starColor,
      propsRef.current.manifestUniverse
    );

    // ============================================================================
    // INTERACTION, RAYCASTING & CAMERA CONTROLLER
    // ============================================================================

    let systemYaw = 0.16;
    let focusYawOffset = 0;
    let userPitch = initialAspect < 0.75 ? 0.72 : 0.52;
    let userZoomScale = 1.0;
    let isPointerDown = false;
    let dragActivated = false;
    let maxPointerMove = 0;
    let downPointerType = "mouse";
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let lastY = 0;
    const activePointers = new Map<number, { x: number; y: number }>();
    let lastPinchDist: number | null = null;
    let wasPinching = false;

    let currentHoveredPlanet: string | null = null;
    let currentHoveredMoon: string | null = null;

    const currentLookAt = new THREE.Vector3(0, 0, 0);
    const desiredLookAt = new THREE.Vector3(0, 0, 0);
    const desiredCamPos = new THREE.Vector3(
      0,
      18.5,
      initialAspect < 0.75 ? 68 : 37.5
    );
    const tempWorld = new THREE.Vector3();
    const projVec = new THREE.Vector3();
    const pickProjVec = new THREE.Vector3();
    const scratchAnchor = new THREE.Vector3();
    const scratchCamOffset = new THREE.Vector3();
    const scratchForward = new THREE.Vector3();
    const scratchRight = new THREE.Vector3();
    const scratchUp = new THREE.Vector3();
    const worldUp = new THREE.Vector3(0, 1, 0);
    const scratchLabelWorld = new THREE.Vector3();
    const starLabelWorld = new THREE.Vector3(0, 2.75, 0);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    const updateNdc = (clientX: number, clientY: number) => {
      const rect = renderer!.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      return rect;
    };

    const projectWorldToClient = (
      worldPos: THREE.Vector3,
      rect: DOMRect
    ): { x: number; y: number; z: number } | null => {
      pickProjVec.copy(worldPos).project(camera);
      if (pickProjVec.z < -1 || pickProjVec.z > 1) return null;
      return {
        x: rect.left + (pickProjVec.x * 0.5 + 0.5) * rect.width,
        y: rect.top + (-pickProjVec.y * 0.5 + 0.5) * rect.height,
        z: pickProjVec.z,
      };
    };

    const pickTarget = (
      clientX: number,
      clientY: number,
      forgivingTouch = false
    ) => {
      const rect = updateNdc(clientX, clientY);
      raycaster.setFromCamera(pointerNdc, camera);

      const ap = propsRef.current.activePlanet;
      if (ap !== null) {
        const activePr = planetRuntimes.find((p) => p.id === ap);
        if (!activePr) return null;

        if (moonInstanced) {
          const instHits = raycaster.intersectObject(moonInstanced, false);
          for (const hit of instHits) {
            if (hit.instanceId !== undefined) {
              const mr = moonIndexLookup[hit.instanceId];
              if (mr && mr.planetId === ap) {
                return {
                  kind: "moon" as const,
                  planetId: mr.planetId,
                  moonId: mr.id,
                };
              }
            }
          }
        }

        const moonTouchRadius = forgivingTouch ? 40 : 20;
        let bestMoon: { moonId: string; dist: number; z: number } | null = null;
        for (const mr of activePr.moons) {
          const sp = projectWorldToClient(mr.worldPos, rect);
          if (!sp) continue;
          const dist = Math.hypot(clientX - sp.x, clientY - sp.y);
          if (
            dist <= moonTouchRadius &&
            (!bestMoon ||
              dist < bestMoon.dist - 4 ||
              (Math.abs(dist - bestMoon.dist) <= 4 && sp.z < bestMoon.z))
          ) {
            bestMoon = { moonId: mr.id, dist, z: sp.z };
          }
        }
        if (bestMoon) {
          return { kind: "moon" as const, planetId: ap, moonId: bestMoon.moonId };
        }
        return null;
      }

      const directHits = raycaster.intersectObjects(planetDirectMeshes, false);
      for (const hit of directHits) {
        const data = hit.object.userData as {
          kind?: string;
          planetId?: string;
        };
        if (data.kind === "planet" && data.planetId) {
          return { kind: "planet" as const, planetId: data.planetId };
        }
      }

      const planetTouchRadius = forgivingTouch ? 40 : 22;
      let bestPlanet: { planetId: string; dist: number; z: number } | null =
        null;
      for (const pr of planetRuntimes) {
        const sp = projectWorldToClient(pr.group.position, rect);
        if (!sp) continue;
        const dist = Math.hypot(clientX - sp.x, clientY - sp.y);
        if (
          dist <= planetTouchRadius &&
          (!bestPlanet ||
            dist < bestPlanet.dist - 4 ||
            (Math.abs(dist - bestPlanet.dist) <= 4 && sp.z < bestPlanet.z))
        ) {
          bestPlanet = { planetId: pr.id, dist, z: sp.z };
        }
      }
      if (bestPlanet) {
        return { kind: "planet" as const, planetId: bestPlanet.planetId };
      }

      const starHits = raycaster.intersectObject(sunMesh, false);
      if (starHits.length > 0) return { kind: "star" as const };
      if (forgivingTouch) {
        const starSp = projectWorldToClient(starOrigin, rect);
        if (starSp && Math.hypot(clientX - starSp.x, clientY - starSp.y) <= 36) {
          return { kind: "star" as const };
        }
      }

      if (!forgivingTouch) {
        const orbitHits = raycaster.intersectObjects(orbitHitMeshes, false);
        for (const hit of orbitHits) {
          const data = hit.object.userData as {
            kind?: string;
            planetId?: string;
          };
          if (data.kind === "planet" && data.planetId) {
            return { kind: "planet" as const, planetId: data.planetId };
          }
        }
      }

      return null;
    };

    const getPinchDistance = () => {
      const pts = Array.from(activePointers.values());
      if (pts.length < 2) return null;
      return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    };

    const onPointerDown = (e: PointerEvent) => {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      renderer!.domElement.setPointerCapture?.(e.pointerId);
      if (activePointers.size === 1) {
        isPointerDown = true;
        dragActivated = false;
        maxPointerMove = 0;
        downPointerType = e.pointerType || "mouse";
        wasPinching = false;
        lastPinchDist = null;
        downX = e.clientX;
        downY = e.clientY;
        lastX = e.clientX;
        lastY = e.clientY;
      } else if (activePointers.size >= 2) {
        isPointerDown = false;
        dragActivated = false;
        wasPinching = true;
        lastPinchDist = getPinchDistance();
      }
    };

    let lastRaycastMs = 0;
    let lastPointerX = -1;
    let lastPointerY = -1;

    const onPointerMove = (e: PointerEvent) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (activePointers.size >= 2) {
        const dist = getPinchDistance();
        if (
          dist !== null &&
          lastPinchDist !== null &&
          lastPinchDist > 8 &&
          dist > 8
        ) {
          const ratio = lastPinchDist / dist;
          userZoomScale = Math.max(0.65, Math.min(1.55, userZoomScale * ratio));
        }
        lastPinchDist = dist;
        return;
      }

      if (isPointerDown && activePointers.has(e.pointerId)) {
        const distFromDown = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (distFromDown > maxPointerMove) maxPointerMove = distFromDown;
        const dragThreshold =
          (e.pointerType || downPointerType) === "touch" ? 18 : 7;
        if (!dragActivated) {
          if (distFromDown < dragThreshold) return;
          dragActivated = true;
          lastX = e.clientX;
          lastY = e.clientY;
          renderer!.domElement.style.cursor = "grabbing";
          return;
        }
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        if (propsRef.current.activePlanet !== null) {
          focusYawOffset -= dx * 0.0052;
        } else {
          systemYaw -= dx * 0.0052;
        }
        userPitch = Math.max(-0.42, Math.min(1.16, userPitch + dy * 0.0042));
        renderer!.domElement.style.cursor = "grabbing";
        return;
      }

      if (e.pointerType === "touch") return;
      const now = performance.now();
      if (
        Math.abs(e.clientX - lastPointerX) < 1 &&
        Math.abs(e.clientY - lastPointerY) < 1
      ) {
        return;
      }
      if (now - lastRaycastMs < 40) return;
      lastRaycastMs = now;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;

      const hit = pickTarget(e.clientX, e.clientY, false);
      const nextPlanet = hit && hit.kind === "planet" ? hit.planetId : null;
      const nextMoon = hit && hit.kind === "moon" ? hit.moonId : null;
      if (nextPlanet !== currentHoveredPlanet) {
        currentHoveredPlanet = nextPlanet;
        setHoveredPlanetId(nextPlanet);
      }
      if (nextMoon !== currentHoveredMoon) {
        currentHoveredMoon = nextMoon;
        setHoveredMoonId(nextMoon);
      }
      renderer!.domElement.style.cursor = hit ? "pointer" : "grab";
    };

    const handlePointerEnd = (e: PointerEvent, allowTap: boolean) => {
      const hadPointer = activePointers.has(e.pointerId);
      const wasSinglePointer = activePointers.size === 1 && hadPointer;
      const wasDrag = dragActivated;
      activePointers.delete(e.pointerId);

      if (activePointers.size < 2) lastPinchDist = null;
      if (activePointers.size === 1) {
        const remaining = Array.from(activePointers.values())[0];
        lastX = remaining.x;
        lastY = remaining.y;
        isPointerDown = true;
        dragActivated = true;
        return;
      }

      isPointerDown = false;
      dragActivated = false;
      renderer!.domElement.style.cursor = "grab";

      if (allowTap && wasSinglePointer && !wasPinching && !wasDrag) {
        const endDist = Math.hypot(e.clientX - downX, e.clientY - downY);
        const totalMove = Math.max(maxPointerMove, endDist);
        const isTouch = (e.pointerType || downPointerType) === "touch";
        const tapSlop = isTouch ? 20 : 8;
        if (totalMove < tapSlop) {
          if (legoSolar.handleTap(e.clientX, e.clientY, isTouch)) return; // @lego
          const hit =
            pickTarget(e.clientX, e.clientY, isTouch) ??
            pickTarget(downX, downY, isTouch);
          if (hit) {
            if (isTouch) lastCanvasTouchNavMsRef.current = performance.now();
            if (hit.kind === "moon") {
              propsRef.current.onSelectMoon(hit.planetId, hit.moonId);
            } else if (hit.kind === "planet") {
              propsRef.current.onSelectPlanet(hit.planetId);
            } else if (hit.kind === "star") {
              propsRef.current.onSelectPlanet(null);
            }
          } else if (
            propsRef.current.activePlanet ||
            propsRef.current.activeMoon
          ) {
            if (isTouch) lastCanvasTouchNavMsRef.current = performance.now();
            propsRef.current.onStepBack?.();
          }
        }
      }
      wasPinching = false;
    };

    const onPointerUp = (e: PointerEvent) => handlePointerEnd(e, true);
    const onPointerCancel = (e: PointerEvent) => handlePointerEnd(e, false);

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userZoomScale = Math.max(
        0.65,
        Math.min(1.55, userZoomScale + e.deltaY * 0.0007)
      );
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

    let sizeCacheDirty = true;
    const onResize = () => {
      if (!container || !renderer) return;
      const w = container.clientWidth || window.innerWidth;
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      const aspect = w / h;
      camera.aspect = aspect;
      const camCfg = visualConfigRef.current.camera;
      camera.fov =
        aspect < 0.75 ? Math.min(68, camCfg.fov + 16) : camCfg.fov;
      camera.updateProjectionMatrix();
      applyPixelRatio(activeTier);
      renderer.setSize(w, h);
      syncBloomPipeline(activeTier);
      activeWindCount = resolveWindCount(activeTier, w);
      windGeo.setDrawRange(0, activeWindCount);
      sizeCacheDirty = true;
    };
    window.addEventListener("resize", onResize);

    // ============================================================================
    // DOM LABEL PROJECTION (>= 0.5px DIRTY GUARD)
    // ============================================================================

    const labelCache = new WeakMap<
      HTMLElement,
      { x: number; y: number; visible: boolean }
    >();
    const labelSizeCache = new WeakMap<
      HTMLElement,
      { w: number; h: number }
    >();

    interface ProjectedLabelItem {
      key: string;
      el: HTMLElement;
      anchorY: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }

    const hideLabel = (el: HTMLElement | null) => {
      if (!el) return;
      const prev = labelCache.get(el);
      if (!prev || prev.visible) {
        el.style.opacity = "0";
        el.style.pointerEvents = "none";
        labelCache.set(el, {
          x: prev?.x ?? -999,
          y: prev?.y ?? -999,
          visible: false,
        });
      }
    };

    const getLabelSize = (el: HTMLElement, refresh: boolean) => {
      const cached = labelSizeCache.get(el);
      if (cached && !refresh) return cached;
      const measured = {
        w: Math.max(40, el.offsetWidth || 120),
        h: Math.max(28, el.offsetHeight || 44),
      };
      labelSizeCache.set(el, measured);
      return measured;
    };

    const visibleLabelQueue: ProjectedLabelItem[] = [];

    const queueLabel = (
      key: string,
      el: HTMLElement | null,
      worldPos: THREE.Vector3,
      visible: boolean,
      w: number,
      h: number,
      safeTop: number,
      safeBottom: number,
      maxRight: number,
      padX: number,
      refreshSizes: boolean,
      yOffsetPx = 0
    ) => {
      if (!el) return;
      if (!visible) {
        hideLabel(el);
        return;
      }
      projVec.copy(worldPos).project(camera);
      const inFront = projVec.z >= -1 && projVec.z <= 1;
      const rawSx = (projVec.x * 0.5 + 0.5) * w;
      const rawSy = (-projVec.y * 0.5 + 0.5) * h + yOffsetPx;
      const { w: labelW, h: labelH } = getLabelSize(el, refreshSizes);
      const halfW = labelW * 0.5;
      const minSx = Math.min(w * 0.5, halfW + padX);
      const maxSx = Math.max(minSx, maxRight - halfW);
      const sx = Math.max(minSx, Math.min(maxSx, rawSx));
      const sy = Math.max(safeTop + labelH, Math.min(safeBottom, rawSy));
      const hasRightPanel = w >= 900 && Boolean(propsRef.current.activeMoon);
      const blockedByRightPanel = hasRightPanel && rawSx > w - 490;
      const onScreen =
        inFront &&
        rawSx >= -36 &&
        rawSx <= w + 36 &&
        rawSy > -20 &&
        rawSy < h + 24 &&
        !blockedByRightPanel;
      if (!onScreen) {
        hideLabel(el);
        return;
      }
      visibleLabelQueue.push({
        key,
        el,
        anchorY: rawSy,
        x: sx,
        y: sy,
        width: labelW,
        height: labelH,
      });
    };

    const flushResolvedLabels = (
      safeTop: number,
      safeBottom: number,
      starCoreAvoid?: { x: number; y: number; rx: number; ry: number } | null
    ) => {
      const n = visibleLabelQueue.length;
      if (n === 0) return;

      visibleLabelQueue.sort(
        (a, b) => a.anchorY - b.anchorY || a.key.localeCompare(b.key)
      );

      const avoidStarCore = () => {
        if (!starCoreAvoid) return;
        const { x: scx, y: scy, rx, ry } = starCoreAvoid;
        for (let i = 0; i < n; i++) {
          const item = visibleLabelQueue[i];
          if (item.key === "star") continue;
          const halfW = item.width * 0.5;
          if (Math.abs(item.x - scx) >= halfW + rx) continue;
          const top = item.y - item.height;
          const bottom = item.y;
          const starTop = scy - ry;
          const starBottom = scy + ry;
          if (bottom > starTop && top < starBottom) {
            const centerY = (top + bottom) * 0.5;
            const aboveY = starTop - 6;
            const belowY = starBottom + 6 + item.height;
            const canGoAbove = aboveY >= safeTop + item.height;
            const canGoBelow = belowY <= safeBottom;
            if (centerY < scy && canGoAbove) {
              item.y = aboveY;
            } else if (canGoBelow) {
              item.y = belowY;
            } else if (canGoAbove) {
              item.y = aboveY;
            }
          }
        }
      };

      const gapX = 6;
      const gapY = 6;
      const resolvePairOverlaps = () => {
        for (let iter = 0; iter < 5; iter++) {
          let movedAny = false;
          for (let i = 0; i < n; i++) {
            const a = visibleLabelQueue[i];
            for (let j = i + 1; j < n; j++) {
              const b = visibleLabelQueue[j];
              if (Math.abs(a.x - b.x) >= (a.width + b.width) * 0.5 + gapX) {
                continue;
              }
              const overlap = a.y + gapY - (b.y - b.height);
              if (overlap > 0.1) {
                movedAny = true;
                const minAY = safeTop + a.height;
                const maxBY = safeBottom;
                const half = overlap * 0.5;
                const nextAY = Math.max(minAY, a.y - half);
                const pushedUp = a.y - nextAY;
                const remDown = overlap - pushedUp;
                const nextBY = Math.min(maxBY, b.y + remDown);
                const pushedDown = nextBY - b.y;
                const remUp = overlap - pushedUp - pushedDown;
                a.y = Math.max(minAY, nextAY - remUp);
                b.y = nextBY;
              }
            }
          }
          if (!movedAny) break;
        }
      };

      avoidStarCore();
      resolvePairOverlaps();
      avoidStarCore();

      visibleLabelQueue.sort(
        (a, b) => a.y - b.y || a.anchorY - b.anchorY || a.key.localeCompare(b.key)
      );

      for (let i = 0; i < n; i++) {
        const a = visibleLabelQueue[i];
        for (let j = i + 1; j < n; j++) {
          const b = visibleLabelQueue[j];
          if (Math.abs(a.x - b.x) < (a.width + b.width) * 0.5 + gapX) {
            const minBY = a.y + gapY + b.height;
            if (b.y < minBY) b.y = Math.min(safeBottom, minBY);
          }
        }
      }
      for (let j = n - 1; j >= 0; j--) {
        const b = visibleLabelQueue[j];
        for (let i = j - 1; i >= 0; i--) {
          const a = visibleLabelQueue[i];
          if (Math.abs(a.x - b.x) < (a.width + b.width) * 0.5 + gapX) {
            const maxAY = b.y - b.height - gapY;
            if (a.y > maxAY) a.y = Math.max(safeTop + a.height, maxAY);
          }
        }
      }

      for (let i = 0; i < n; i++) {
        const item = visibleLabelQueue[i];
        const prev = labelCache.get(item.el);
        if (!prev || !prev.visible) {
          item.el.style.opacity = "1";
          item.el.style.pointerEvents = "auto";
        }
        if (
          !prev ||
          !prev.visible ||
          Math.abs(item.x - prev.x) >= 0.5 ||
          Math.abs(item.y - prev.y) >= 0.5
        ) {
          item.el.style.transform = `translate3d(${item.x.toFixed(1)}px, ${item.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
          labelCache.set(item.el, { x: item.x, y: item.y, visible: true });
        }
      }
      visibleLabelQueue.length = 0;
    };

    // ============================================================================
    // MAIN RAF LOOP WITH ROLLING FRAME-TIME AUTO LAG PROTECTION (< 40fps FOR > 2s)
    // ============================================================================

    let lastFocusKey = "";
    let lastPlanetKey: string | null = null;
    let rafId = 0;
    let isPaused = false;
    let wasPropPaused = false;
    let frameCounter = 0;
    let fpsFrames = 0;
    let fpsWindowStart = performance.now();
    let lowFpsAccumMs = 0;
    const warmupUntilMs = performance.now() + 1800;
    let lastFrameMs = performance.now();
    let elapsedSec = 0;
    let smoothBass = 0;
    let smoothEnergy = 0;

    let lastDrawCalls = 0;
    let lastMeasuredFps = 60;
    let lastFrameDurationMs = 16.6;

    const applyVisualConfigLive = (partial: PartialVisualConfig) => {
      let next: VisualConfig;
      try {
        next = mergeVisualConfig(visualConfigRef.current, partial);
      } catch {
        return;
      }
      visualConfigRef.current = next;

      // Renderer
      if (renderer) {
        renderer.toneMappingExposure = next.renderer.exposure;
      }
      scene.background = new THREE.Color(next.renderer.backgroundHex);
      syncBloomPipeline(activeTier);
      if (bloomPass) {
        bloomPass.strength = next.renderer.bloomStrength;
        bloomPass.threshold = next.renderer.bloomThreshold;
        bloomPass.radius = next.renderer.bloomRadius;
      }

      // Star & stardust
      sunMat.color
        .set(propsRef.current.starColor || "#FFF5D6")
        .multiplyScalar(next.star.coreBrightness);
      windMat.opacity = next.star.dustBrightness;
      activeWindCount = resolveWindCount(
        activeTier,
        container.clientWidth || window.innerWidth
      );
      windGeo.setDrawRange(0, activeWindCount);

      // Lights
      sunLight.intensity = next.lighting.starLightIntensity;
      fillLight.intensity = next.lighting.frontFillIntensity;
      ambientLight.intensity = next.lighting.ambientIntensity;
      hemiLight.intensity = next.lighting.hemiIntensity;

      // Planets & per-planet overrides
      let forceOrbitRecolor = false;
      for (const pr of planetRuntimes) {
        const ov = next.planets.perPlanetOverrides[pr.id];
        pr.standardMat.envMapIntensity =
          (pr.bodyClass === "earth-like" ? 1.25 : 0.72) *
          next.lighting.envMapIntensity;

        const targetScale =
          pr.radius * next.planets.globalScale * (ov?.scale ?? 1.0);
        pr.surfaceMesh.scale.setScalar(targetScale);
        if (pr.cloudMesh) pr.cloudMesh.scale.setScalar(targetScale);
        pr.atmosMesh.scale.setScalar(targetScale);
        if (pr.ringMesh) pr.ringMesh.scale.setScalar(targetScale);

        pr.atmosUniforms.uColor.value.set(
          ov?.atmosphereColor || pr.atmosphereColor
        );
        pr.atmosUniforms.uFresnelIntensity.value =
          ov?.fresnelIntensity ?? next.planets.fresnelIntensity;
        pr.atmosUniforms.uFresnelPower.value = next.planets.fresnelPower;

        if (pr.ringMat) {
          pr.ringMat.emissiveIntensity =
            ov?.ringBrightness ?? next.planets.ringBrightness;
        }

        if (ov?.accentColor) {
          pr.orbitColor.set(ov.accentColor);
        } else {
          pr.orbitColor.copy(pr.baseOrbitColor);
        }
        // Force immediate batched orbit color update
        if (batchedOrbitColorAttr) {
          const arr = batchedOrbitColorAttr.array as Float32Array;
          const op = pr.orbitOpacity;
          const cr = pr.orbitColor.r * op;
          const cg = pr.orbitColor.g * op;
          const cb = pr.orbitColor.b * op;
          const end = pr.orbitVertexStart + pr.orbitVertexCount;
          for (let vi = pr.orbitVertexStart; vi < end; vi++) {
            arr[vi * 3] = cr;
            arr[vi * 3 + 1] = cg;
            arr[vi * 3 + 2] = cb;
          }
          forceOrbitRecolor = true;
        }
      }
      if (forceOrbitRecolor && batchedOrbitColorAttr) {
        batchedOrbitColorAttr.needsUpdate = true;
      }

      // Camera FOV
      const cw = container.clientWidth || window.innerWidth;
      const ch = Math.max(1, container.clientHeight || window.innerHeight);
      const nextFov =
        cw / ch < 0.75
          ? Math.min(68, next.camera.fov + 16)
          : next.camera.fov;
      if (Math.abs(camera.fov - nextFov) > 0.01) {
        camera.fov = nextFov;
        camera.updateProjectionMatrix();
      }
    };

    if (engineRef) {
      engineRef.current = {
        applyVisualConfig: applyVisualConfigLive,
        getVisualConfig: () => cloneVisualConfig(visualConfigRef.current),
        getPerfStats: (): SolarPerfStats => ({
          fps: lastMeasuredFps,
          frameMs: Number(lastFrameDurationMs.toFixed(2)),
          drawCalls: lastDrawCalls,
          tier: activeTier,
          dpr: renderer ? renderer.getPixelRatio() : 1,
          textures: renderer ? renderer.info.memory.textures : 0,
          geometries: renderer ? renderer.info.memory.geometries : 0,
        }),
      };
    }

    const animate = () => {
      if (isPaused || disposed) return;
      rafId = requestAnimationFrame(animate);
      frameCounter++;
      fpsFrames++;
      const nowMs = performance.now();

      if (propsRef.current.paused) {
        wasPropPaused = true;
        fpsFrames = 0;
        fpsWindowStart = nowMs;
        lowFpsAccumMs = 0;
        return;
      }
      if (wasPropPaused) {
        wasPropPaused = false;
        lastFrameMs = nowMs;
        fpsWindowStart = nowMs;
        fpsFrames = 0;
        sizeCacheDirty = true;
      }

      const windowElapsed = nowMs - fpsWindowStart;
      if (windowElapsed >= 500) {
        const measuredFps = Math.round(
          (fpsFrames * 1000) / Math.max(1, windowElapsed)
        );
        lastMeasuredFps = measuredFps;
        lastFrameDurationMs = windowElapsed / Math.max(1, fpsFrames);
        renderer?.domElement.setAttribute("data-solar-fps", String(measuredFps));
        renderer?.domElement.setAttribute(
          "data-solar-draw-calls",
          String(lastDrawCalls)
        );
        renderer?.domElement.setAttribute(
          "data-solar-vram-textures",
          String(renderer.info.memory.textures)
        );
        renderer?.domElement.setAttribute(
          "data-solar-vram-geometries",
          String(renderer.info.memory.geometries)
        );
        fpsFrames = 0;
        fpsWindowStart = nowMs;

        if (currentQualityPref === "auto" && nowMs > warmupUntilMs) {
          if (measuredFps < 40) {
            lowFpsAccumMs += windowElapsed;
            if (lowFpsAccumMs >= 2000) {
              lowFpsAccumMs = 0;
              const lower = stepDownTier(activeTier);
              if (lower) {
                setEffectiveTier(lower, true);
              }
            }
          } else {
            lowFpsAccumMs = 0;
          }
        }
      }

      const isMobileDrawerOpen =
        Boolean(propsRef.current.activeMoon) &&
        (container.clientWidth || window.innerWidth) < 768;
      if (isMobileDrawerOpen && frameCounter % 3 !== 0) {
        return;
      }

      const dt = Math.min(Math.max(0, (nowMs - lastFrameMs) / 1000), 0.05);
      lastFrameMs = nowMs;
      elapsedSec += dt;
      const t = elapsedSec;

      const {
        activePlanet: ap,
        activeMoon: am,
        audioElement: aEl,
        audioActive: aOn,
        externalAudioEnergyRef: extRef,
        isWarping: warping,
      } = propsRef.current;
      const extE = extRef?.current ?? 0;

      const w = container.clientWidth || window.innerWidth;
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      const aspect = w / h;
      const isPortrait = aspect < 0.75;
      const isCompact = w < 900;

      const focusKey = `${mountedUniverseId}:${ap ?? "sys"}:${am ?? "none"}`;
      if (focusKey !== lastFocusKey) {
        lastFocusKey = focusKey;
        sizeCacheDirty = true;
        userZoomScale = 1.0;
        if (ap !== lastPlanetKey) {
          lastPlanetKey = ap;
          focusYawOffset = 0;
        }
        if (ap && !am) {
          userPitch = isPortrait ? 0.48 : 0.28;
        } else if (ap && am) {
          userPitch = isPortrait ? 0.22 : 0.2;
        } else {
          userPitch = isPortrait ? 0.72 : 0.52;
        }
      }

      let targetBass = 0.06 + Math.sin(t * 1.9) * 0.025 + extE * 0.55;
      let targetEnergy = 0.09 + Math.cos(t * 1.5) * 0.025 + extE * 0.65;
      if (aEl && aOn) {
        const rig = ensureAudioRig(aEl);
        if (rig) {
          rig.analyser.getByteFrequencyData(rig.bins);
          let bSum = 0;
          let eSum = 0;
          for (let i = 0; i < 8; i++) bSum += rig.bins[i];
          for (let i = 0; i < Math.min(36, rig.bins.length); i++)
            eSum += rig.bins[i];
          targetBass = Math.max(targetBass, Math.min(1, bSum / (8 * 170)));
          targetEnergy = Math.max(targetEnergy, Math.min(1, eSum / (36 * 145)));
        }
      }
      smoothBass += (targetBass - smoothBass) * 0.16;
      smoothEnergy += (targetEnergy - smoothEnergy) * 0.14;

      const vis = visualConfigRef.current;
      starInstanced.rotation.y = t * 0.004;
      sunMesh.rotation.y = t * 0.055;
      sunMesh.scale.setScalar(1 + smoothBass * 0.06);
      const nonBloomBoost =
        activeTier === "high" && vis.renderer.bloomEnabled ? 0.0 : 0.08;
      const coronaScale = vis.star.innerGlowScale + smoothBass * 2.6;
      innerCoronaSprite.scale.set(coronaScale, coronaScale, 1);
      innerGlowMat.opacity = Math.min(
        1.0,
        vis.star.innerGlowOpacity + nonBloomBoost + smoothEnergy * 0.14
      );
      const outerScale = vis.star.outerGlowScale + smoothEnergy * 3.4;
      outerCoronaSprite.scale.set(outerScale, outerScale, 1);
      outerGlowMat.opacity = Math.min(
        1.0,
        vis.star.outerGlowOpacity + nonBloomBoost + smoothEnergy * 0.14
      );

      // Update swirling golden stardust around ENCORECUT CORE
      if (!ap || frameCounter % 2 === 0) {
        const windAttr = windGeo.getAttribute(
          "position"
        ) as THREE.BufferAttribute;
        const windStep = ap ? dt * 2 : dt;
        for (let i = 0; i < activeWindCount; i++) {
          const wd = windDirs[i];
          wd.radius += windStep * wd.speed * (0.68 + smoothBass * 1.7);
          if (wd.radius > 8.6) wd.radius = 2.3;
          const swirlAng = (wd.radius - 2.3) * 0.24 + t * 0.08;
          const cs = Math.cos(swirlAng);
          const sn = Math.sin(swirlAng);
          const rx = wd.dir.x * cs - wd.dir.z * sn;
          const rz = wd.dir.x * sn + wd.dir.z * cs;
          windAttr.setXYZ(
            i,
            rx * wd.radius,
            wd.dir.y * wd.radius,
            rz * wd.radius
          );
        }
        windAttr.needsUpdate = true;
      }

      let focusedPlanetRuntime: PlanetRuntime | null = null;
      let focusedMoonRuntime: MoonInstanceRuntime | null = null;
      let moonsDirty = false;
      let orbitColorsDirty = false;

      for (const pr of planetRuntimes) {
        const isPlanetFocused = ap === pr.id;
        if (isPlanetFocused) focusedPlanetRuntime = pr;

        const pOv = vis.planets.perPlanetOverrides[pr.id];
        const orbitMult =
          vis.camera.orbitSpeedMultiplier * (pOv?.orbitSpeedMultiplier ?? 1.0);
        const speedFactor = ap ? (isPlanetFocused ? 0.025 : 0.14) : 1.0;
        pr.angle += pr.orbitSpeed * dt * speedFactor * orbitMult;

        const x = Math.cos(pr.angle) * pr.orbitRadius;
        const z = Math.sin(pr.angle) * pr.orbitRadius;
        const y = Math.sin(pr.angle) * pr.orbitRadius * Math.sin(pr.orbitTilt);
        pr.group.position.set(x, y, z);

        pr.surfaceMesh.rotation.y += dt * (isPlanetFocused ? 0.09 : 0.14);
        if (pr.cloudMesh && pr.cloudMesh.visible) {
          pr.cloudMesh.rotation.y +=
            dt * (isPlanetFocused ? 0.13 : 0.19) * vis.planets.cloudSpeed;
        }

        const hoverTarget =
          currentHoveredPlanet === pr.id ||
          labelHoveredPlanetRef.current === pr.id ||
          isPlanetFocused
            ? 1.0
            : 0.0;
        pr.hoverValue += (hoverTarget - pr.hoverValue) * 0.12;
        pr.atmosUniforms.uHover.value = pr.hoverValue;

        const targetOrbitOpacity = ap
          ? isPlanetFocused
            ? Math.min(0.9, vis.planets.orbitRingOpacity + 0.24)
            : 0.08
          : currentHoveredPlanet === pr.id ||
              labelHoveredPlanetRef.current === pr.id
            ? Math.min(0.95, vis.planets.orbitRingOpacity + 0.44)
            : vis.planets.orbitRingOpacity;
        const nextOrbitOp =
          pr.orbitOpacity + (targetOrbitOpacity - pr.orbitOpacity) * 0.12;
        if (Math.abs(nextOrbitOp - pr.orbitOpacity) > 0.0015 && batchedOrbitColorAttr) {
          pr.orbitOpacity = nextOrbitOp;
          const arr = batchedOrbitColorAttr.array as Float32Array;
          const cr = pr.orbitColor.r * nextOrbitOp;
          const cg = pr.orbitColor.g * nextOrbitOp;
          const cb = pr.orbitColor.b * nextOrbitOp;
          const end = pr.orbitVertexStart + pr.orbitVertexCount;
          for (let vi = pr.orbitVertexStart; vi < end; vi++) {
            arr[vi * 3] = cr;
            arr[vi * 3 + 1] = cg;
            arr[vi * 3 + 2] = cb;
          }
          orbitColorsDirty = true;
        }

        for (const mr of pr.moons) {
          const isMoonFocused = isPlanetFocused && am === mr.id;
          if (isMoonFocused) focusedMoonRuntime = mr;

          const moonSpeedFactor = isMoonFocused
            ? 0.03
            : isPlanetFocused
              ? 0.24
              : 0.65;
          mr.angle += mr.orbitSpeed * dt * moonSpeedFactor;

          const mx = Math.cos(mr.angle) * mr.orbitRadius;
          const mz = Math.sin(mr.angle) * mr.orbitRadius;
          const my =
            Math.sin(mr.angle) * mr.orbitRadius * Math.sin(mr.inclination);
          mr.worldPos.set(x + mx, y + my, z + mz);

          const targetScale = isPlanetFocused
            ? mr.radius * (isMoonFocused ? 1.24 : 1.08)
            : mr.radius * 0.72;
          mr.currentScale += (targetScale - mr.currentScale) * 0.12;

          if (moonInstanced) {
            moonDummy.position.copy(mr.worldPos);
            moonDummy.scale.setScalar(mr.currentScale);
            moonDummy.rotation.set(0, t * 0.28 + mr.instanceIndex, 0);
            moonDummy.updateMatrix();
            moonInstanced.setMatrixAt(mr.instanceIndex, moonDummy.matrix);
            moonsDirty = true;

            const isMoonLit =
              isMoonFocused ||
              currentHoveredMoon === mr.id ||
              labelHoveredMoonRef.current === mr.id;
            moonInstanced.setColorAt(
              mr.instanceIndex,
              isMoonLit ? mr.accentColor : mr.baseColor
            );
          }

          const mOrbitMat = mr.orbitLine.material as THREE.LineBasicMaterial;
          const targetMoonOrbitOp = isPlanetFocused
            ? isMoonFocused
              ? 0.62
              : 0.28
            : currentHoveredPlanet === pr.id
              ? 0.18
              : 0.0;
          mOrbitMat.opacity += (targetMoonOrbitOp - mOrbitMat.opacity) * 0.12;
          mr.orbitLine.visible = mOrbitMat.opacity > 0.005;
        }
      }

      if (orbitColorsDirty && batchedOrbitColorAttr) {
        batchedOrbitColorAttr.needsUpdate = true;
      }

      if (moonsDirty && moonInstanced) {
        moonInstanced.instanceMatrix.needsUpdate = true;
        if (moonInstanced.instanceColor) {
          moonInstanced.instanceColor.needsUpdate = true;
        }
      }

      const driftX = Math.sin(t * 0.26) * 0.22;
      const driftY = Math.cos(t * 0.21) * 0.14;
      const warpPull = warping ? 1.48 : 1.0;

      if (!focusedPlanetRuntime) {
        desiredLookAt.set(0, 0, 0);
        const distScale = vis.camera.overviewDistance / 37.5;
        const baseDist =
          (isPortrait ? 78 * distScale : isCompact ? 49 * distScale : vis.camera.overviewDistance) *
          userZoomScale *
          warpPull;
        const yaw = systemYaw + t * 0.02;
        desiredCamPos.set(
          Math.sin(yaw) * Math.cos(userPitch) * baseDist + driftX,
          Math.sin(userPitch) * baseDist + 1.4 + driftY,
          Math.cos(yaw) * Math.cos(userPitch) * baseDist
        );
      } else if (!focusedMoonRuntime) {
        const pPos = focusedPlanetRuntime.group.position;
        desiredLookAt.copy(pPos);
        const orbitSpan =
          focusedPlanetRuntime.moons[focusedPlanetRuntime.moons.length - 1]
            ?.orbitRadius ?? 3.2;
        const halfTanV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
        const halfTanH = halfTanV * Math.max(0.35, aspect);
        const minPortraitDist =
          (orbitSpan + 1.05) / Math.max(0.18, halfTanH * 0.88);
        const dist =
          (isPortrait
            ? Math.max(orbitSpan * 4.5, minPortraitDist)
            : isCompact
              ? orbitSpan * 3.2
              : orbitSpan * 2.5) *
          userZoomScale *
          warpPull;
        const inwardYaw = Math.atan2(-pPos.x, -pPos.z);
        const yaw = inwardYaw + 1.22 + focusYawOffset;
        desiredCamPos.set(
          pPos.x + Math.sin(yaw) * Math.cos(userPitch) * dist + driftX * 0.4,
          pPos.y + Math.sin(userPitch) * dist + 0.5 + driftY * 0.4,
          pPos.z + Math.cos(yaw) * Math.cos(userPitch) * dist
        );
      } else {
        const pPos = focusedPlanetRuntime.group.position;
        tempWorld.copy(focusedMoonRuntime.worldPos);
        if (isCompact) {
          scratchAnchor.copy(pPos);
        } else {
          scratchAnchor.lerpVectors(pPos, tempWorld, 0.36);
        }
        const dist =
          (focusedPlanetRuntime.radius *
            (isPortrait ? 7.2 : isCompact ? 6.8 : 6.2) +
            2.1) *
          userZoomScale *
          warpPull;
        const inwardYaw = Math.atan2(-pPos.x, -pPos.z);
        const yaw = inwardYaw + 1.22 + focusYawOffset;

        scratchCamOffset.set(
          Math.sin(yaw) * Math.cos(userPitch) * dist + driftX * 0.25,
          Math.sin(userPitch) * dist + 0.4 + driftY * 0.25,
          Math.cos(yaw) * Math.cos(userPitch) * dist
        );
        desiredCamPos.copy(scratchAnchor).add(scratchCamOffset);

        scratchForward.subVectors(scratchAnchor, desiredCamPos).normalize();
        scratchRight.crossVectors(scratchForward, worldUp).normalize();
        scratchUp.crossVectors(scratchRight, scratchForward).normalize();

        desiredLookAt.copy(scratchAnchor);
        if (isCompact) {
          desiredLookAt.addScaledVector(scratchUp, -dist * 0.26);
        } else {
          desiredLookAt.addScaledVector(scratchRight, dist * 0.26);
        }
      }

      const lerpAlpha = 1 - Math.exp(-vis.camera.dampingFactor * dt);
      camera.position.lerp(desiredCamPos, lerpAlpha);
      currentLookAt.lerp(desiredLookAt, lerpAlpha);
      camera.lookAt(currentLookAt);

      // Keep soft front fill light gently aligned to the viewer so inner planets never become black silhouettes
      fillLight.position
        .copy(camera.position)
        .normalize()
        .multiplyScalar(42);

      renderer!.info.reset();
      if (composer && activeTier === "high" && vis.renderer.bloomEnabled) {
        if (bloomPass) {
          bloomPass.strength = isMobileDrawerOpen
            ? Math.min(0.16, vis.renderer.bloomStrength)
            : vis.renderer.bloomStrength;
        }
        composer.render();
      } else {
        renderer!.render(scene, camera);
      }
      lastDrawCalls = renderer!.info.render.calls;

      const padX = isCompact ? 10 : 14;
      const safeTop = ap ? (isCompact ? 108 : 96) : isCompact ? 94 : 76;
      const safeBottom = !ap
        ? isCompact
          ? h - 196
          : h - 168
        : isCompact
          ? am
            ? Math.max(180, h * 0.37)
            : h - 118
          : h - 104;
      const hasRightPanel = w >= 900 && Boolean(am);
      const maxRight = hasRightPanel ? w - 515 : w - padX;
      const refreshSizes = sizeCacheDirty || frameCounter % 15 === 0;
      sizeCacheDirty = false;
      visibleLabelQueue.length = 0;

      let starCoreAvoid: { x: number; y: number; rx: number; ry: number } | null =
        null;
      if (!ap) {
        projVec.copy(starOrigin).project(camera);
        if (projVec.z >= -1 && projVec.z <= 1) {
          const coreR = isPortrait ? 34 : 44;
          starCoreAvoid = {
            x: (projVec.x * 0.5 + 0.5) * w,
            y: (-projVec.y * 0.5 + 0.5) * h,
            rx: coreR,
            ry: coreR,
          };
        }
      }

      queueLabel(
        "star",
        starLabelRef.current,
        starLabelWorld,
        !ap,
        w,
        h,
        safeTop,
        safeBottom,
        maxRight,
        padX,
        refreshSizes,
        -4
      );

      for (const pr of planetRuntimes) {
        const isPlanetFocused = ap === pr.id;
        scratchLabelWorld.set(
          pr.group.position.x,
          pr.group.position.y + pr.radius + 0.65,
          pr.group.position.z
        );
        const showPlanetLabel = !ap || (isPlanetFocused && !am);
        queueLabel(
          `planet:${pr.id}`,
          planetLabelRefs.current[pr.id] ?? null,
          scratchLabelWorld,
          showPlanetLabel,
          w,
          h,
          safeTop,
          safeBottom,
          maxRight,
          padX,
          refreshSizes,
          -2
        );

        for (const mr of pr.moons) {
          tempWorld.copy(mr.worldPos);
          tempWorld.y += mr.radius + 0.38;
          const showMoonLabel =
            isPlanetFocused && (!am || (!isCompact && am !== null));
          queueLabel(
            `moon:${mr.id}`,
            moonLabelRefs.current[mr.id] ?? null,
            tempWorld,
            showMoonLabel,
            w,
            h,
            safeTop,
            safeBottom,
            maxRight,
            padX,
            refreshSizes,
            -2
          );
        }
      }

      legoSolar.update(performance.now()); // @lego
      flushResolvedLabels(safeTop, safeBottom, starCoreAvoid);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        isPaused = true;
        cancelAnimationFrame(rafId);
      } else if (isPaused && !disposed) {
        isPaused = false;
        lastFrameMs = performance.now();
        fpsWindowStart = lastFrameMs;
        fpsFrames = 0;
        lowFpsAccumMs = 0;
        rafId = requestAnimationFrame(animate);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    if (!document.hidden) {
      rafId = requestAnimationFrame(animate);
    } else {
      isPaused = true;
    }

    return () => {
      disposed = true;
      if (engineRef) engineRef.current = null;
      applyQualityRef.current = null;
      switchUniverseRef.current = null;
      isPaused = true;
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      renderer?.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer?.domElement.removeEventListener("wheel", onWheel);

      disposeCurrentUniverse();
      disposeBloomPipeline();
      for (const d of persistentDisposables) {
        try {
          d.dispose();
        } catch {
          // Ignore double-dispose
        }
      }
      legoSolar.dispose(); // @lego
      renderer?.dispose();
      renderer?.forceContextLoss();
      renderer?.domElement.remove();
    };
  }, [is2DMode]);

  const active2DFocusedPlanet = is2DMode && activePlanet
    ? activePlanets.find((p) => p.id === activePlanet) ?? null
    : null;

  return (
    <div
      className="fixed inset-0 z-0 overflow-hidden bg-[#05060B]"
      data-solar-engine={engineMode}
      data-solar-universe={universeId}
      data-solar-planet={activePlanet ?? "system"}
      data-solar-moon={activeMoon ?? "none"}
      data-solar-quality={qualityPreference}
      data-solar-effective-tier={effectiveTierState}
      data-solar-draw-calls={is2DMode ? "0" : undefined}
    >
      {is2DMode ? (
        <div
          data-spatial-engine="2d"
          data-solar-draw-calls="0"
          data-solar-vram-textures="0"
          data-solar-vram-geometries="0"
          className={`relative h-full w-full overflow-hidden bg-[#05060B] transition-opacity duration-200 ${
            isWarping ? "opacity-25" : "opacity-100"
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && (activePlanet || activeMoon)) {
              onStepBack?.();
            }
          }}
        >
          {/* Ambient golden core radial backdrop */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(circle at 50% 48%, rgba(255,217,102,0.22) 0%, rgba(255,146,48,0.06) 24%, rgba(5,6,11,0.98) 62%)",
            }}
          />

          {/* Zero-WebGL 2D Orbital Rings & Golden Stardust SVG */}
          <svg
            aria-hidden="true"
            viewBox="0 0 1000 620"
            preserveAspectRatio="xMidYMid meet"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <defs>
              <radialGradient id="core2dGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#FFFCE8" stopOpacity="1" />
                <stop offset="35%" stopColor="#FFD966" stopOpacity="0.65" />
                <stop offset="70%" stopColor="#FF8C2A" stopOpacity="0.18" />
                <stop offset="100%" stopColor="#FF4D1C" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle cx="500" cy="300" r="95" fill="url(#core2dGlow)" />
            <circle cx="500" cy="300" r="26" fill={starColor || "#FFF5D6"} />
            {activePlanets.map((p, idx) => {
              const rx = 128 + idx * 72;
              const ry = rx * 0.52;
              const isSelected = activePlanet === p.id;
              return (
                <ellipse
                  key={`orbit2d:${p.id}`}
                  cx="500"
                  cy="300"
                  rx={rx}
                  ry={ry}
                  fill="none"
                  stroke={p.accent}
                  strokeOpacity={isSelected ? 0.72 : 0.34}
                  strokeWidth={isSelected ? 1.8 : 1.1}
                />
              );
            })}
          </svg>

          {/* Interactive 2D Star & Sprite Planets */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative aspect-[1000/620] w-full max-w-[1200px]">
              {/* Center Star Trigger */}
              <button
                type="button"
                onClick={() => onSelectPlanet(null)}
                className="pointer-events-auto absolute top-[48.4%] left-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center cursor-pointer"
              >
                <span className="mb-14 font-mono-tech text-[9px] font-semibold tracking-[0.34em] uppercase text-[#D9FF00]/90">
                  {universeName}
                </span>
              </button>

              {activePlanets.map((planet, idx) => {
                const rxPct = ((128 + idx * 72) / 1000) * 100;
                const ryPct = (((128 + idx * 72) * 0.52) / 620) * 100;
                const leftPct = 50 + Math.cos(planet.initialAngle) * rxPct;
                const topPct = 48.4 + Math.sin(planet.initialAngle) * ryPct;
                const isFocused = activePlanet === planet.id;
                const badge = planetBadges?.[planet.id];
                const spritePx = planet.hasRings ? 78 : 54;
                return (
                  <button
                    key={`2d:${universeId}:${planet.id}`}
                    type="button"
                    data-planet-trigger={planet.id}
                    onClick={() => onSelectPlanet(planet.id)}
                    style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                    className={`pointer-events-auto group absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center cursor-pointer transition-transform duration-200 hover:scale-110 ${
                      isFocused ? "scale-110 z-20" : "z-10"
                    }`}
                  >
                    <div className="mb-1 flex items-baseline gap-1 whitespace-nowrap font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)] sm:text-[10px]">
                      <span style={{ color: planet.accent }}>{planet.code}</span>
                      <span className="text-[#F7F7F2]">{planet.label}</span>
                      {badge && (
                        <span
                          className="hidden text-[8px] opacity-85 sm:inline"
                          style={{ color: planet.accent }}
                        >
                          · {badge}
                        </span>
                      )}
                    </div>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={planet.spriteUrl}
                      alt={planet.label}
                      width={spritePx}
                      height={spritePx}
                      style={{ width: spritePx, height: spritePx }}
                      className="object-contain drop-shadow-[0_0_16px_rgba(255,217,102,0.28)]"
                    />
                  </button>
                );
              })}

              {/* 2D Moon Quick-Select Pills when a planet is focused */}
              {active2DFocusedPlanet && active2DFocusedPlanet.moons.length > 0 && (
                <div className="pointer-events-auto absolute bottom-[12%] left-1/2 z-30 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2">
                  {active2DFocusedPlanet.moons.map((moon) => {
                    const isSelected = activeMoon === moon.id;
                    const mBadge = moonBadges?.[moon.id];
                    return (
                      <button
                        key={`2d-moon:${moon.id}`}
                        type="button"
                        data-moon-trigger={moon.id}
                        onClick={() =>
                          onSelectMoon(active2DFocusedPlanet.id, moon.id)
                        }
                        className={`glass-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase transition-all cursor-pointer ${
                          isSelected
                            ? "border-[#D9FF00] text-[#D9FF00]"
                            : "text-[#F7F7F2] hover:border-white/40"
                        }`}
                      >
                        <span style={{ color: moon.accent }}>{moon.shortTag}</span>
                        <span>{moon.label}</span>
                        {mBadge && (
                          <span className="opacity-75">({mBadge})</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          ref={containerRef}
          className={`h-full w-full touch-none transition-opacity duration-200 ${
            isWarping ? "opacity-25" : "opacity-100"
          }`}
        />
      )}

      {/* Warp Transition Pulse Veil */}
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-0 z-20 transition-opacity duration-200 ${
          isWarping ? "opacity-100" : "opacity-0"
        }`}
        style={{
          background:
            "radial-gradient(circle at 50% 50%, rgba(0,229,255,0.22) 0%, rgba(7,7,10,0.92) 72%)",
        }}
      />

      {/* BORDERLESS EDITORIAL SPATIAL TYPOGRAPHY LABELS + 1PX LEADER LINES */}
      <div
        aria-hidden={paused || is2DMode}
        className={`pointer-events-none fixed inset-0 z-10 overflow-hidden transition-opacity duration-200 ${
          paused || isWarping || is2DMode
            ? "invisible opacity-0"
            : "visible opacity-100"
        }`}
      >
        {/* Central Sonic Star Editorial Callout */}
        <button
          ref={starLabelRef}
          type="button"
          onClick={() => {
            if (performance.now() - lastCanvasTouchNavMsRef.current < 350) return;
            onSelectPlanet(null);
          }}
          style={{
            opacity: 0,
            willChange: "transform, opacity",
            textShadow:
              "0 1px 3px rgba(5,6,11,0.98), 0 0 10px rgba(5,6,11,0.95), 0 2px 18px rgba(5,6,11,0.92), 0 0 28px rgba(5,6,11,0.85)",
          }}
          className="group fixed top-0 left-0 flex min-h-[44px] flex-col items-center justify-end px-2 cursor-pointer sm:min-h-0 sm:px-0"
        >
          <span className="font-mono-tech text-[9px] font-semibold tracking-[0.34em] uppercase text-[#D9FF00]/90 transition-colors group-hover:text-[#D9FF00]">
            {universeName}
          </span>
          <span
            className="mt-1.5 block h-5 w-px"
            style={{
              background:
                "linear-gradient(180deg, rgba(217,255,0,0.65) 0%, rgba(217,255,0,0) 100%)",
            }}
          />
        </button>

        {/* Dynamic Planet Editorial Labels */}
        {activePlanets.map((planet) => {
          const isHovered = hoveredPlanetId === planet.id;
          const isFocused = activePlanet === planet.id;
          const badge = planetBadges?.[planet.id];
          return (
            <button
              key={`${universeId}:${planet.id}`}
              ref={(el) => {
                planetLabelRefs.current[planet.id] = el;
              }}
              type="button"
              onClick={() => {
                if (performance.now() - lastCanvasTouchNavMsRef.current < 350)
                  return;
                onSelectPlanet(planet.id);
              }}
              onMouseEnter={() => {
                labelHoveredPlanetRef.current = planet.id;
                setHoveredPlanetId(planet.id);
              }}
              onMouseLeave={() => {
                if (labelHoveredPlanetRef.current === planet.id) {
                  labelHoveredPlanetRef.current = null;
                }
                setHoveredPlanetId((cur) => (cur === planet.id ? null : cur));
              }}
              onFocus={() => {
                labelHoveredPlanetRef.current = planet.id;
                setHoveredPlanetId(planet.id);
              }}
              onBlur={() => {
                if (labelHoveredPlanetRef.current === planet.id) {
                  labelHoveredPlanetRef.current = null;
                }
                setHoveredPlanetId((cur) => (cur === planet.id ? null : cur));
              }}
              data-planet-trigger={planet.id}
              style={{
                opacity: 0,
                willChange: "transform, opacity",
                textShadow:
                  "0 1px 3px rgba(5,6,11,0.98), 0 0 10px rgba(5,6,11,0.95), 0 2px 18px rgba(5,6,11,0.92), 0 0 28px rgba(5,6,11,0.85)",
              }}
              className="group fixed top-0 left-0 flex min-h-[44px] flex-col items-center justify-end px-2 cursor-pointer sm:min-h-0 sm:px-0"
            >
              <div className="flex max-w-[calc(100vw-24px)] items-baseline gap-1.5 whitespace-nowrap sm:max-w-none sm:gap-2">
                <span
                  className="font-mono-tech text-[9px] font-bold tracking-[0.14em] sm:text-[10px] sm:tracking-[0.18em]"
                  style={{ color: planet.accent }}
                >
                  {planet.code}
                </span>
                <span
                  className={`text-[11px] font-semibold tracking-[0.12em] uppercase transition-all sm:text-[12px] sm:tracking-[0.18em] ${
                    isHovered || isFocused
                      ? "text-white"
                      : "text-[#F7F7F2]/92 group-hover:text-white"
                  }`}
                >
                  {planet.label}
                </span>
                {badge && (
                  <span
                    className="hidden font-mono-tech text-[9px] tracking-[0.12em] uppercase opacity-85 sm:inline"
                    style={{ color: planet.accent }}
                  >
                    · {badge}
                  </span>
                )}
              </div>
              <span
                className={`block max-w-[240px] truncate font-mono-tech text-[9px] tracking-[0.1em] text-[#F7F7F2]/80 transition-all duration-200 ${
                  isHovered || isFocused
                    ? "mt-0.5 max-h-4 opacity-100"
                    : "mt-0 max-h-0 overflow-hidden opacity-0"
                }`}
              >
                {planet.subtitle}
              </span>
              <span
                className="mt-1 block h-px transition-all duration-200"
                style={{
                  width: isHovered || isFocused ? "100%" : "28%",
                  backgroundColor: planet.accent,
                  opacity: isHovered || isFocused ? 0.9 : 0.45,
                }}
              />
              <span
                className="block h-5 w-px"
                style={{
                  background: `linear-gradient(180deg, ${planet.accent} 0%, transparent 100%)`,
                  opacity: isHovered || isFocused ? 0.95 : 0.55,
                }}
              />
            </button>
          );
        })}

        {/* Dynamic Orbiting Moon Editorial Labels */}
        {activePlanets.flatMap((planet) =>
          planet.moons.map((moon) => {
            const isSelected = activeMoon === moon.id;
            const isHovered = hoveredMoonId === moon.id;
            const badge = moonBadges?.[moon.id];
            return (
              <button
                key={`${universeId}:${planet.id}:${moon.id}`}
                ref={(el) => {
                  moonLabelRefs.current[moon.id] = el;
                }}
                type="button"
                onClick={() => {
                  if (performance.now() - lastCanvasTouchNavMsRef.current < 350)
                    return;
                  onSelectMoon(planet.id, moon.id);
                }}
                onMouseEnter={() => {
                  labelHoveredMoonRef.current = moon.id;
                  setHoveredMoonId(moon.id);
                }}
                onMouseLeave={() => {
                  if (labelHoveredMoonRef.current === moon.id) {
                    labelHoveredMoonRef.current = null;
                  }
                  setHoveredMoonId((cur) => (cur === moon.id ? null : cur));
                }}
                onFocus={() => {
                  labelHoveredMoonRef.current = moon.id;
                  setHoveredMoonId(moon.id);
                }}
                onBlur={() => {
                  if (labelHoveredMoonRef.current === moon.id) {
                    labelHoveredMoonRef.current = null;
                  }
                  setHoveredMoonId((cur) => (cur === moon.id ? null : cur));
                }}
                data-moon-trigger={moon.id}
                style={{
                  opacity: 0,
                  willChange: "transform, opacity",
                  textShadow:
                    "0 1px 3px rgba(5,6,11,0.98), 0 0 10px rgba(5,6,11,0.95), 0 2px 18px rgba(5,6,11,0.92), 0 0 28px rgba(5,6,11,0.85)",
                }}
                className="group fixed top-0 left-0 flex min-h-[44px] flex-col items-center justify-end px-2 cursor-pointer sm:min-h-0 sm:px-0"
              >
                <div className="flex max-w-[calc(100vw-24px)] items-baseline gap-1 whitespace-nowrap sm:max-w-none sm:gap-1.5">
                  <span
                    className="font-mono-tech text-[9px] font-bold tracking-[0.12em] sm:tracking-[0.16em]"
                    style={{ color: moon.accent }}
                  >
                    {moon.shortTag}
                  </span>
                  <span
                    className={`text-[10px] font-semibold tracking-[0.1em] uppercase transition-colors sm:text-[11px] sm:tracking-[0.14em] ${
                      isSelected || isHovered
                        ? "text-white"
                        : "text-[#F7F7F2]/88 group-hover:text-white"
                    }`}
                  >
                    {moon.label}
                  </span>
                  {badge && (
                    <span
                      className="font-mono-tech text-[8px] uppercase opacity-85 sm:text-[9px]"
                      style={{ color: moon.accent }}
                    >
                      ({badge})
                    </span>
                  )}
                </div>
                <span
                  className="mt-1 block h-px transition-all duration-200"
                  style={{
                    width: isSelected || isHovered ? "100%" : "24%",
                    backgroundColor: moon.accent,
                    opacity: isSelected || isHovered ? 0.95 : 0.4,
                  }}
                />
                <span
                  className="block h-4 w-px"
                  style={{
                    background: `linear-gradient(180deg, ${moon.accent} 0%, transparent 100%)`,
                    opacity: isSelected || isHovered ? 0.95 : 0.5,
                  }}
                />
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
