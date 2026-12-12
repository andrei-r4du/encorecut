import * as THREE from "three";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";

export type QualityPreference = "auto" | "high" | "medium" | "low" | "2d";
export type ResolvedLodTier = "high" | "medium" | "low";
export type EffectiveRenderMode = ResolvedLodTier | "2d";
export type PlanetMapKey = "albedo" | "normal" | "orm" | "clouds" | "rings";

export interface ManifestLodEntry {
  width: number;
  height: number;
  webp: Partial<Record<PlanetMapKey, string>>;
  ktx2?: Partial<Record<PlanetMapKey, string>>;
  webpBytes: number;
  ktx2Bytes: number;
}

export interface ManifestMoonEntry {
  id: string;
  name: string;
  route: string;
  orbitRadius: number;
  orbitAngle: number;
  radiusScale: number;
  color: string;
}

export interface ManifestPlanetEntry {
  id: string;
  name: string;
  route: string;
  importance: "primary" | "secondary" | "utility";
  bodyClass: "earth-like" | "gas-giant" | "dwarf";
  styleMode: "iss-realistic" | "hubble-vivid" | "balanced";
  seed: number;
  hasRings: boolean;
  hasClouds: boolean;
  atmosphereColor: string;
  atmosphereDensity: number;
  axialTilt: number;
  orbitRadius: number;
  orbitAngle: number;
  radiusScale: number;
  moons: ManifestMoonEntry[];
  sprite: string;
  spriteBytes: number;
  lods: Record<ResolvedLodTier, ManifestLodEntry>;
}

export interface ManifestUniverseEntry {
  id: string;
  name: string;
  subtitle: string;
  role: string;
  seed: number;
  position: { x: number; y: number };
  starColor: string;
  accentColor: string;
  mapSvg: string;
  planets: ManifestPlanetEntry[];
}

export interface ManifestConnectionEntry {
  id: string;
  fromUniverse: string;
  toUniverse: string;
  fromPlanet: string;
  toPlanet: string;
  label: string;
  color: string;
  bidirectional: boolean;
}

export interface MultiverseManifest {
  version: number;
  generator: string;
  name: string;
  availableFormats: string[];
  ktx2Encoder: string;
  multiverseMapSvg: string;
  universes: ManifestUniverseEntry[];
  connections: ManifestConnectionEntry[];
}

export interface DynamicMoonDescriptor {
  id: string;
  planetId: string;
  label: string;
  shortTag: string;
  subtitle: string;
  accent: string;
  orbitRadius: number;
  radius: number;
  angleOffset: number;
  orbitSpeed: number;
  inclination: number;
}

export interface DynamicPlanetDescriptor {
  id: string;
  universeId: string;
  code: string;
  label: string;
  subtitle: string;
  route: string;
  importance: "primary" | "secondary" | "utility";
  bodyClass: "earth-like" | "gas-giant" | "dwarf";
  styleMode: "iss-realistic" | "hubble-vivid" | "balanced";
  seed: number;
  accent: string;
  atmosphereColor: string;
  atmosphereDensity: number;
  hasClouds: boolean;
  hasRings: boolean;
  orbitRadius: number;
  radius: number;
  initialAngle: number;
  orbitSpeed: number;
  orbitTilt: number;
  axialTilt: number;
  spriteUrl: string;
  moons: DynamicMoonDescriptor[];
}

export interface LoadedPlanetTextures {
  tier: ResolvedLodTier;
  albedo: THREE.Texture;
  normal: THREE.Texture | null;
  orm: THREE.Texture | null;
  clouds: THREE.Texture | null;
  rings: THREE.Texture | null;
}

export const QUALITY_STORAGE_KEY = "encorecut_solar_quality_v1";
export const DEFAULT_UNIVERSE_ID = "encore-core";

export const LOD_SEGMENTS: Record<ResolvedLodTier, number> = {
  high: 64,
  medium: 40,
  low: 24,
};

export const PIXEL_RATIO_CAP: Record<ResolvedLodTier, number> = {
  high: 1.5,
  medium: 1.25,
  low: 1.0,
};

export const STAR_COUNT_BY_TIER: Record<ResolvedLodTier, number> = {
  high: 1100,
  medium: 680,
  low: 340,
};

/** Fast synchronous path to pre-baked 256x256 transparent planet sprite (.webp). */
export function getPlanetSpriteUrl(
  planetId: string,
  universeId: string = DEFAULT_UNIVERSE_ID
): string {
  return `/assets/universes/${universeId}/${planetId}/sprite.webp`;
}

export function readStoredQualityPreference(): QualityPreference {
  if (typeof window === "undefined") return "auto";
  try {
    const raw = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (
      raw === "auto" ||
      raw === "high" ||
      raw === "medium" ||
      raw === "low" ||
      raw === "2d"
    ) {
      return raw;
    }
  } catch {
    // Ignore storage access errors (private browsing)
  }
  return "auto";
}

export function writeStoredQualityPreference(pref: QualityPreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(QUALITY_STORAGE_KEY, pref);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Determine the starting quality tier when AUTO mode is active.
 * Desktop defaults to HIGH; constrained/mobile devices default to MEDIUM (or LOW).
 */
export function resolveInitialAutoTier(): ResolvedLodTier {
  if (typeof window === "undefined") return "high";
  const width = window.innerWidth || 1440;
  const cores = navigator.hardwareConcurrency || 8;
  const memGb =
    (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const coarsePointer =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (reducedMotion || cores <= 2 || memGb <= 2) {
    return "low";
  }
  if (width < 820 || coarsePointer || cores <= 4 || memGb <= 4) {
    return "medium";
  }
  return "high";
}

export function stepDownTier(tier: ResolvedLodTier): ResolvedLodTier | null {
  if (tier === "high") return "medium";
  if (tier === "medium") return "low";
  return null;
}

// ============================================================================
// CACHED MANIFEST FETCH
// ============================================================================

let manifestPromise: Promise<MultiverseManifest | null> | null = null;
let manifestCache: MultiverseManifest | null = null;

export function loadUniverseManifest(): Promise<MultiverseManifest | null> {
  if (manifestCache) return Promise.resolve(manifestCache);
  if (manifestPromise) return manifestPromise;

  manifestPromise = fetch("/assets/universes/manifest.json", {
    cache: "no-cache",
  })
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json()) as MultiverseManifest;
      manifestCache = data;
      return data;
    })
    .catch(() => {
      manifestPromise = null;
      return null;
    });

  return manifestPromise;
}

export function getUniverseFromManifest(
  manifest: MultiverseManifest | null,
  universeId: string = DEFAULT_UNIVERSE_ID
): ManifestUniverseEntry | null {
  if (!manifest) return null;
  return (
    manifest.universes.find((u) => u.id === universeId) ??
    manifest.universes[0] ??
    null
  );
}

export function getPlanetSummary(planet: ManifestPlanetEntry): string {
  if (planet.id === "capture") return "Stage clips, custom uploads & studio audio sync";
  if (planet.id === "cinema") return "9:16 playback, A/B audition & safe-zone share";
  if (planet.id === "war-room") return "Live clips, multi-angle supercut, approvals & ROI";
  if (planet.id === "feed") return "Community vertical concert drops & live reactions";
  if (planet.id === "audio-lab") return "30s studio catalog previews & acoustic phase-lock";
  if (planet.bodyClass === "earth-like") {
    return planet.styleMode === "hubble-vivid"
      ? "Oceanic exoplanet with turquoise shelves & swirling cyclones"
      : "ISS-grade continental world with polar ice & cloud weather";
  }
  if (planet.bodyClass === "gas-giant") {
    return planet.hasRings
      ? "Ringed gas giant with jet-stream bands & Cassini divisions"
      : "Hubble-vivid banded gas giant with anticyclonic storms";
  }
  return "Multi-scale cratered rocky/icy world with raking terrain relief";
}

export function importanceAccentColor(
  importance: "primary" | "secondary" | "utility"
): string {
  if (importance === "primary") return "#D9FF00";
  if (importance === "secondary") return "#00E5FF";
  return "#FF4D1C";
}

export function buildUniversePlanetDescriptors(
  universe: ManifestUniverseEntry
): DynamicPlanetDescriptor[] {
  return universe.planets.map((p, idx) => {
    const code = String(idx + 1).padStart(2, "0");
    const accent = importanceAccentColor(p.importance);
    const orbitRadius = Math.max(6.2, p.orbitRadius);
    const radius = Math.max(0.85, Math.min(1.42, p.radiusScale));
    const initialAngle = (p.orbitAngle * Math.PI) / 180;
    const orbitSpeed = Math.max(0.014, 0.028 - idx * 0.003);
    const orbitTilt = ((idx % 2 === 0 ? 1 : -1) * (0.035 + (idx % 3) * 0.012));
    const axialTilt = ((p.axialTilt * Math.PI) / 180) * (idx % 2 === 0 ? 1 : -1);

    const moons: DynamicMoonDescriptor[] = p.moons.map((m, mi) => ({
      id: m.id,
      planetId: p.id,
      label: m.name,
      shortTag: `${code}${String.fromCharCode(65 + mi)}`,
      subtitle: `${p.name} · Orbital node`,
      accent: m.color || accent,
      orbitRadius: Math.max(2.1, m.orbitRadius),
      radius: Math.max(0.22, Math.min(0.32, m.radiusScale)),
      angleOffset: (m.orbitAngle * Math.PI) / 180,
      orbitSpeed: Math.max(0.14, 0.27 - mi * 0.04),
      inclination: (mi % 2 === 0 ? 1 : -1) * (0.14 + mi * 0.03),
    }));

    return {
      id: p.id,
      universeId: universe.id,
      code,
      label: p.name,
      subtitle: getPlanetSummary(p),
      route: p.route,
      importance: p.importance,
      bodyClass: p.bodyClass,
      styleMode: p.styleMode,
      seed: p.seed,
      accent,
      atmosphereColor: p.atmosphereColor,
      atmosphereDensity: p.atmosphereDensity,
      hasClouds: p.hasClouds,
      hasRings: p.hasRings,
      orbitRadius,
      radius,
      initialAngle,
      orbitSpeed,
      orbitTilt,
      axialTilt,
      spriteUrl: p.sprite || getPlanetSpriteUrl(p.id, universe.id),
      moons,
    };
  });
}

/**
 * Fallback LOD entry builder so planets still load static WebP assets immediately
 * even before manifest.json resolves.
 */
export function buildFallbackPlanetLod(
  universeId: string,
  planetId: string,
  tier: ResolvedLodTier,
  hasClouds: boolean,
  hasRings: boolean
): ManifestLodEntry {
  const base = `/assets/universes/${universeId}/${planetId}/${tier}`;
  const dims =
    tier === "high"
      ? { width: 2048, height: 1024 }
      : tier === "medium"
        ? { width: 1024, height: 512 }
        : { width: 512, height: 256 };
  const webp: Partial<Record<PlanetMapKey, string>> = {
    albedo: `${base}/albedo.webp`,
    normal: `${base}/normal.webp`,
    orm: `${base}/orm.webp`,
  };
  if (hasClouds) webp.clouds = `${base}/clouds.webp`;
  if (hasRings) webp.rings = `${base}/rings.webp`;
  return {
    ...dims,
    webp,
    webpBytes: 0,
    ktx2Bytes: 0,
  };
}

// ============================================================================
// SINGLE SHARED KTX2Loader & TextureLoader WITH AUTOMATIC WEBP FALLBACK
// ============================================================================

let sharedKtx2Loader: KTX2Loader | null = null;
let ktx2SupportedDetected = false;
let sharedTextureLoader: THREE.TextureLoader | null = null;

export function getSharedKtx2Loader(renderer: THREE.WebGLRenderer): KTX2Loader {
  if (!sharedKtx2Loader) {
    sharedKtx2Loader = new KTX2Loader();
    sharedKtx2Loader.setTranscoderPath("/basis/");
  }
  if (!ktx2SupportedDetected) {
    try {
      sharedKtx2Loader.detectSupport(renderer);
      ktx2SupportedDetected = true;
    } catch {
      // Fall back cleanly to WebP TextureLoader if Basis detection fails
    }
  }
  return sharedKtx2Loader;
}

export function getSharedTextureLoader(): THREE.TextureLoader {
  if (!sharedTextureLoader) {
    sharedTextureLoader = new THREE.TextureLoader();
    sharedTextureLoader.setCrossOrigin("anonymous");
  }
  return sharedTextureLoader;
}

function configureTexture(
  tex: THREE.Texture,
  mapKey: PlanetMapKey,
  tier: ResolvedLodTier,
  maxAnisotropy: number
): THREE.Texture {
  const isSrgb =
    mapKey === "albedo" || mapKey === "clouds" || mapKey === "rings";
  tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;

  if (mapKey === "rings") {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  } else {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }

  // Only set mipmap filtering if not already a pre-mipped KTX2 compressed texture
  if (!(tex as THREE.CompressedTexture).isCompressedTexture) {
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
  }

  const desiredAniso = tier === "high" ? 8 : tier === "medium" ? 4 : 1;
  tex.anisotropy = Math.min(Math.max(1, maxAnisotropy), desiredAniso);
  if (mapKey === "orm") {
    tex.channel = 0;
  }
  tex.needsUpdate = true;
  return tex;
}

function loadTextureUrl(
  url: string,
  useKtx2: boolean,
  renderer: THREE.WebGLRenderer
): Promise<THREE.Texture> {
  if (useKtx2) {
    const ktx2 = getSharedKtx2Loader(renderer);
    return new Promise<THREE.Texture>((resolve, reject) => {
      ktx2.load(url, resolve, undefined, reject);
    });
  }
  const loader = getSharedTextureLoader();
  return new Promise<THREE.Texture>((resolve, reject) => {
    loader.load(url, resolve, undefined, reject);
  });
}

async function loadSingleMap(
  lod: ManifestLodEntry,
  mapKey: PlanetMapKey,
  tier: ResolvedLodTier,
  renderer: THREE.WebGLRenderer,
  maxAnisotropy: number
): Promise<THREE.Texture | null> {
  const ktx2Url = lod.ktx2?.[mapKey];
  const webpUrl = lod.webp[mapKey];

  if (ktx2Url) {
    try {
      const tex = await loadTextureUrl(ktx2Url, true, renderer);
      return configureTexture(tex, mapKey, tier, maxAnisotropy);
    } catch {
      // Automatic fallback to WebP when KTX2 decode or fetch fails
    }
  }

  if (!webpUrl) return null;
  try {
    const tex = await loadTextureUrl(webpUrl, false, renderer);
    return configureTexture(tex, mapKey, tier, maxAnisotropy);
  } catch {
    return null;
  }
}

/**
 * Load all textures needed for one planet at a given LOD tier.
 * On LOW tier, only albedo (and rings if ringed) are fetched to keep memory & GPU fetches minimal.
 */
export async function loadPlanetTextureBundle(
  lod: ManifestLodEntry,
  tier: ResolvedLodTier,
  renderer: THREE.WebGLRenderer,
  options: { includeClouds: boolean; includeRings: boolean }
): Promise<LoadedPlanetTextures | null> {
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const isLow = tier === "low";

  const [albedo, normal, orm, clouds, rings] = await Promise.all([
    loadSingleMap(lod, "albedo", tier, renderer, maxAniso),
    isLow
      ? Promise.resolve(null)
      : loadSingleMap(lod, "normal", tier, renderer, maxAniso),
    isLow
      ? Promise.resolve(null)
      : loadSingleMap(lod, "orm", tier, renderer, maxAniso),
    !isLow && options.includeClouds
      ? loadSingleMap(lod, "clouds", tier, renderer, maxAniso)
      : Promise.resolve(null),
    options.includeRings
      ? loadSingleMap(lod, "rings", tier, renderer, maxAniso)
      : Promise.resolve(null),
  ]);

  if (!albedo) {
    normal?.dispose();
    orm?.dispose();
    clouds?.dispose();
    rings?.dispose();
    return null;
  }

  return { tier, albedo, normal, orm, clouds, rings };
}

export function disposeTextureBundle(
  bundle: LoadedPlanetTextures | null | undefined
): void {
  if (!bundle) return;
  bundle.albedo.dispose();
  bundle.normal?.dispose();
  bundle.orm?.dispose();
  bundle.clouds?.dispose();
  bundle.rings?.dispose();
}

// ============================================================================
// SHARED GEOMETRY POOL PER LOD TIER & RADIAL RING UV GEOMETRY
// ============================================================================

export interface SharedPlanetGeometryPool {
  surface: Record<ResolvedLodTier, THREE.SphereGeometry>;
  clouds: Record<ResolvedLodTier, THREE.SphereGeometry>;
  atmosphere: Record<ResolvedLodTier, THREE.SphereGeometry>;
  dispose: () => void;
}

export function createSharedPlanetGeometryPool(): SharedPlanetGeometryPool {
  const surface: Record<ResolvedLodTier, THREE.SphereGeometry> = {
    high: new THREE.SphereGeometry(1, LOD_SEGMENTS.high, LOD_SEGMENTS.high),
    medium: new THREE.SphereGeometry(1, LOD_SEGMENTS.medium, LOD_SEGMENTS.medium),
    low: new THREE.SphereGeometry(1, LOD_SEGMENTS.low, LOD_SEGMENTS.low),
  };

  const clouds: Record<ResolvedLodTier, THREE.SphereGeometry> = {
    high: new THREE.SphereGeometry(1.015, LOD_SEGMENTS.high, LOD_SEGMENTS.high),
    medium: new THREE.SphereGeometry(
      1.015,
      LOD_SEGMENTS.medium,
      LOD_SEGMENTS.medium
    ),
    low: new THREE.SphereGeometry(1.015, LOD_SEGMENTS.low, LOD_SEGMENTS.low),
  };

  const atmosphere: Record<ResolvedLodTier, THREE.SphereGeometry> = {
    high: new THREE.SphereGeometry(1.055, LOD_SEGMENTS.high, LOD_SEGMENTS.high),
    medium: new THREE.SphereGeometry(
      1.055,
      LOD_SEGMENTS.medium,
      LOD_SEGMENTS.medium
    ),
    low: new THREE.SphereGeometry(1.055, LOD_SEGMENTS.low, LOD_SEGMENTS.low),
  };

  return {
    surface,
    clouds,
    atmosphere,
    dispose() {
      surface.high.dispose();
      surface.medium.dispose();
      surface.low.dispose();
      clouds.high.dispose();
      clouds.medium.dispose();
      clouds.low.dispose();
      atmosphere.high.dispose();
      atmosphere.medium.dispose();
      atmosphere.low.dispose();
    },
  };
}

/**
 * Create a RingGeometry with radial UVs (U = 0 at innerRadius -> 1 at outerRadius,
 * V = azimuthal angle 0..1) matching planet-forge's 1D radial RGBA ring strip.
 */
export function createRadialRingGeometry(
  innerRadius: number,
  outerRadius: number,
  thetaSegments = 96
): THREE.RingGeometry {
  const geo = new THREE.RingGeometry(innerRadius, outerRadius, thetaSegments, 1);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const span = Math.max(0.0001, outerRadius - innerRadius);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r = Math.hypot(x, y);
    const u = Math.max(0, Math.min(1, (r - innerRadius) / span));
    const v = Math.atan2(y, x) / (Math.PI * 2) + 0.5;
    uv.setXY(i, u, v);
  }
  uv.needsUpdate = true;
  return geo;
}
