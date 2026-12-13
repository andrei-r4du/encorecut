import { z } from "zod";
import rawVisualConfig from "./visual-config.json";

if (typeof window !== "undefined") {
  z.config({ jitless: true });
}

export const FORBIDDEN_PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const MAX_PLANET_OVERRIDES = 32;

/**
 * Recursively checks an untrusted JSON value for prototype-pollution keys
 * (`__proto__`, `constructor`, `prototype`) or excessive nesting depth.
 */
export function hasForbiddenPrototypeKey(
  value: unknown,
  maxDepth = 20
): boolean {
  if (maxDepth < 0) return true;
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenPrototypeKey(item, maxDepth - 1));
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) return true;
    if (hasForbiddenPrototypeKey(obj[key], maxDepth - 1)) return true;
  }
  return false;
}

export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const SafePlanetIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/, "Planet ID must be alphanumeric, dash, or underscore.")
  .refine(
    (key) => !FORBIDDEN_PROTOTYPE_KEYS.has(key),
    "Forbidden prototype key."
  );

export const PerPlanetVisualOverrideSchema = z
  .object({
    scale: z.number().finite().min(0.4).max(2.2).optional(),
    fresnelIntensity: z.number().finite().min(0).max(2.5).optional(),
    ringBrightness: z.number().finite().min(0).max(2.0).optional(),
    orbitSpeedMultiplier: z.number().finite().min(0).max(3.0).optional(),
    atmosphereColor: HexColorSchema.optional(),
    accentColor: HexColorSchema.optional(),
  })
  .strict();

const RendererSchema = z
  .object({
    exposure: z.number().finite().min(0.1).max(4),
    backgroundHex: HexColorSchema,
    bloomEnabled: z.boolean(),
    bloomStrength: z.number().finite().min(0).max(3),
    bloomThreshold: z.number().finite().min(0).max(1),
    bloomRadius: z.number().finite().min(0).max(1.5),
  })
  .strict();

const StarSchema = z
  .object({
    coreBrightness: z.number().finite().min(0).max(5),
    innerGlowScale: z.number().finite().min(0).max(40),
    innerGlowOpacity: z.number().finite().min(0).max(1),
    outerGlowScale: z.number().finite().min(0).max(80),
    outerGlowOpacity: z.number().finite().min(0).max(1),
    dustBrightness: z.number().finite().min(0).max(3),
    dustCountScale: z.number().finite().min(0).max(4),
  })
  .strict();

const LightingSchema = z
  .object({
    starLightIntensity: z.number().finite().min(0).max(20),
    frontFillIntensity: z.number().finite().min(0).max(5),
    ambientIntensity: z.number().finite().min(0).max(3),
    hemiIntensity: z.number().finite().min(0).max(3),
    envMapIntensity: z.number().finite().min(0).max(4),
  })
  .strict();

const PlanetsSchema = z
  .object({
    globalScale: z.number().finite().min(0.4).max(2.2),
    fresnelIntensity: z.number().finite().min(0).max(2.5),
    fresnelPower: z.number().finite().min(0.5).max(8),
    ringBrightness: z.number().finite().min(0).max(2),
    cloudSpeed: z.number().finite().min(0).max(5),
    orbitRingOpacity: z.number().finite().min(0).max(1),
    perPlanetOverrides: z
      .record(SafePlanetIdSchema, PerPlanetVisualOverrideSchema)
      .refine(
        (rec) => Object.keys(rec).length <= MAX_PLANET_OVERRIDES,
        `At most ${MAX_PLANET_OVERRIDES} per-planet overrides are allowed.`
      ),
  })
  .strict();

const CameraSchema = z
  .object({
    fov: z.number().finite().min(20).max(90),
    overviewDistance: z.number().finite().min(5).max(120),
    dampingFactor: z.number().finite().min(0.1).max(20),
    orbitSpeedMultiplier: z.number().finite().min(0).max(3),
  })
  .strict();

export const VisualConfigSchema = z
  .object({
    renderer: RendererSchema,
    star: StarSchema,
    lighting: LightingSchema,
    planets: PlanetsSchema,
    camera: CameraSchema,
  })
  .strict();

/** Deep-partial schema for imperative `applyVisualConfig(partial)` updates. A `null` per-planet override removes it. */
export const PartialVisualConfigSchema = z
  .object({
    renderer: RendererSchema.partial().strict().optional(),
    star: StarSchema.partial().strict().optional(),
    lighting: LightingSchema.partial().strict().optional(),
    planets: PlanetsSchema.omit({ perPlanetOverrides: true })
      .partial()
      .extend({
        perPlanetOverrides: z
          .record(SafePlanetIdSchema, PerPlanetVisualOverrideSchema.nullable())
          .refine(
            (rec) => Object.keys(rec).length <= MAX_PLANET_OVERRIDES,
            `At most ${MAX_PLANET_OVERRIDES} per-planet overrides are allowed.`
          )
          .optional(),
      })
      .strict()
      .optional(),
    camera: CameraSchema.partial().strict().optional(),
  })
  .strict();

export type PerPlanetVisualOverride = z.infer<typeof PerPlanetVisualOverrideSchema>;
export type VisualConfig = z.infer<typeof VisualConfigSchema>;
export type PartialVisualConfig = {
  renderer?: Partial<VisualConfig["renderer"]>;
  star?: Partial<VisualConfig["star"]>;
  lighting?: Partial<VisualConfig["lighting"]>;
  planets?: Partial<Omit<VisualConfig["planets"], "perPlanetOverrides">> & {
    perPlanetOverrides?: Record<string, PerPlanetVisualOverride | null>;
  };
  camera?: Partial<VisualConfig["camera"]>;
};

export interface SolarPerfStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
  tier: "high" | "medium" | "low" | "2d";
  dpr: number;
  textures: number;
  geometries: number;
}

export interface SolarEngineHandle {
  applyVisualConfig: (partial: PartialVisualConfig) => void;
  getVisualConfig: () => VisualConfig;
  getPerfStats: () => SolarPerfStats;
}

export const DEFAULT_VISUAL_CONFIG: VisualConfig = VisualConfigSchema.parse(rawVisualConfig);

export function cloneVisualConfig(cfg: VisualConfig): VisualConfig {
  const overrides: Record<string, PerPlanetVisualOverride> = {};
  for (const [id, o] of Object.entries(cfg.planets.perPlanetOverrides)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(id)) continue;
    overrides[id] = { ...o };
  }
  return {
    renderer: { ...cfg.renderer },
    star: { ...cfg.star },
    lighting: { ...cfg.lighting },
    planets: { ...cfg.planets, perPlanetOverrides: overrides },
    camera: { ...cfg.camera },
  };
}

/** Drops `undefined` values and prototype-pollution keys so a partial never blanks or pollutes base fields. */
function defined<T extends object>(obj: T | undefined): Partial<T> {
  const out: Partial<T> = {};
  if (!obj) return out;
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) continue;
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/**
 * Deep-merges `partial` into `base` (never mutating either) and validates the
 * result with `VisualConfigSchema.parse` — throws a ZodError on out-of-range or
 * malformed values.
 */
export function mergeVisualConfig(base: VisualConfig, partial: PartialVisualConfig): VisualConfig {
  if (hasForbiddenPrototypeKey(partial)) {
    throw new Error("Forbidden prototype key in visual config update.");
  }
  const next = cloneVisualConfig(base);
  if (partial.renderer) Object.assign(next.renderer, defined(partial.renderer));
  if (partial.star) Object.assign(next.star, defined(partial.star));
  if (partial.lighting) Object.assign(next.lighting, defined(partial.lighting));
  if (partial.camera) Object.assign(next.camera, defined(partial.camera));
  if (partial.planets) {
    const { perPlanetOverrides, ...rest } = partial.planets;
    Object.assign(next.planets, defined(rest));
    if (perPlanetOverrides) {
      for (const [id, override] of Object.entries(perPlanetOverrides)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(id)) continue;
        if (override === null) {
          delete next.planets.perPlanetOverrides[id];
        } else if (override !== undefined) {
          const existing = Object.prototype.hasOwnProperty.call(
            next.planets.perPlanetOverrides,
            id
          )
            ? next.planets.perPlanetOverrides[id]
            : undefined;
          next.planets.perPlanetOverrides[id] = {
            ...existing,
            ...defined(override),
          };
        }
      }
    }
  }
  return VisualConfigSchema.parse(next);
}
