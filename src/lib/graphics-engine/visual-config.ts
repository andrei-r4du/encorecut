import { z } from "zod";
import rawVisualConfig from "./visual-config.json";

export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const PerPlanetVisualOverrideSchema = z.object({
  scale: z.number().min(0.4).max(2.2).optional(),
  fresnelIntensity: z.number().min(0).max(2.5).optional(),
  ringBrightness: z.number().min(0).max(2.0).optional(),
  orbitSpeedMultiplier: z.number().min(0).max(3.0).optional(),
  atmosphereColor: HexColorSchema.optional(),
  accentColor: HexColorSchema.optional(),
});

const RendererSchema = z.object({
  exposure: z.number().min(0.1).max(4),
  backgroundHex: HexColorSchema,
  bloomEnabled: z.boolean(),
  bloomStrength: z.number().min(0).max(3),
  bloomThreshold: z.number().min(0).max(1),
  bloomRadius: z.number().min(0).max(1.5),
});

const StarSchema = z.object({
  coreBrightness: z.number().min(0).max(5),
  innerGlowScale: z.number().min(0).max(40),
  innerGlowOpacity: z.number().min(0).max(1),
  outerGlowScale: z.number().min(0).max(80),
  outerGlowOpacity: z.number().min(0).max(1),
  dustBrightness: z.number().min(0).max(3),
  dustCountScale: z.number().min(0).max(4),
});

const LightingSchema = z.object({
  starLightIntensity: z.number().min(0).max(20),
  frontFillIntensity: z.number().min(0).max(5),
  ambientIntensity: z.number().min(0).max(3),
  hemiIntensity: z.number().min(0).max(3),
  envMapIntensity: z.number().min(0).max(4),
});

const PlanetsSchema = z.object({
  globalScale: z.number().min(0.4).max(2.2),
  fresnelIntensity: z.number().min(0).max(2.5),
  fresnelPower: z.number().min(0.5).max(8),
  ringBrightness: z.number().min(0).max(2),
  cloudSpeed: z.number().min(0).max(5),
  orbitRingOpacity: z.number().min(0).max(1),
  perPlanetOverrides: z.record(z.string().min(1), PerPlanetVisualOverrideSchema),
});

const CameraSchema = z.object({
  fov: z.number().min(20).max(90),
  overviewDistance: z.number().min(5).max(120),
  dampingFactor: z.number().min(0.1).max(20),
  orbitSpeedMultiplier: z.number().min(0).max(3),
});

export const VisualConfigSchema = z.object({
  renderer: RendererSchema,
  star: StarSchema,
  lighting: LightingSchema,
  planets: PlanetsSchema,
  camera: CameraSchema,
});

/** Deep-partial schema for imperative `applyVisualConfig(partial)` updates. A `null` per-planet override removes it. */
export const PartialVisualConfigSchema = z.object({
  renderer: RendererSchema.partial().optional(),
  star: StarSchema.partial().optional(),
  lighting: LightingSchema.partial().optional(),
  planets: PlanetsSchema.omit({ perPlanetOverrides: true })
    .partial()
    .extend({
      perPlanetOverrides: z
        .record(z.string().min(1), PerPlanetVisualOverrideSchema.nullable())
        .optional(),
    })
    .optional(),
  camera: CameraSchema.partial().optional(),
});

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

/** Drops `undefined` values so a partial never blanks out a defined base field. */
function defined<T extends object>(obj: T | undefined): Partial<T> {
  const out: Partial<T> = {};
  if (!obj) return out;
  for (const [k, v] of Object.entries(obj)) {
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
        if (override === null) {
          delete next.planets.perPlanetOverrides[id];
        } else if (override !== undefined) {
          next.planets.perPlanetOverrides[id] = {
            ...next.planets.perPlanetOverrides[id],
            ...defined(override),
          };
        }
      }
    }
  }
  return VisualConfigSchema.parse(next);
}
