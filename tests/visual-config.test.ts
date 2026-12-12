import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_VISUAL_CONFIG,
  PartialVisualConfigSchema,
  VisualConfigSchema,
  cloneVisualConfig,
  mergeVisualConfig,
  type VisualConfig,
} from "@/lib/graphics-engine/visual-config";
import { GET, POST } from "@/app/api/dev/visual-config/route";

const CONFIG_PATH = path.join(process.cwd(), "src", "lib", "graphics-engine", "visual-config.json");
const CONFIG_DIR = path.dirname(CONFIG_PATH);
const MANIFEST_PATH = path.join(process.cwd(), "public", "assets", "universes", "manifest.json");
const TIERS = ["high", "medium", "low"] as const;

function postRequest(body: unknown): Request {
  return new Request("http://localhost/api/dev/visual-config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function tmpFiles(): string[] {
  return fs.readdirSync(CONFIG_DIR).filter((f) => f.endsWith(".tmp"));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("visual-config.json", () => {
  it("parses cleanly against VisualConfigSchema", () => {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    const parsed = VisualConfigSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    expect(Object.keys(raw).sort()).toEqual(["camera", "lighting", "planets", "renderer", "star"]);
  });

  it("DEFAULT_VISUAL_CONFIG exposes the calibrated groups", () => {
    expect(DEFAULT_VISUAL_CONFIG.renderer.backgroundHex).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(typeof DEFAULT_VISUAL_CONFIG.renderer.bloomEnabled).toBe("boolean");
    expect(DEFAULT_VISUAL_CONFIG.planets.perPlanetOverrides).toBeTypeOf("object");
    expect(DEFAULT_VISUAL_CONFIG.camera.fov).toBeGreaterThan(0);
  });
});

describe("cloneVisualConfig", () => {
  it("deep clones so mutations never alias", () => {
    const base = mergeVisualConfig(DEFAULT_VISUAL_CONFIG, {
      planets: { perPlanetOverrides: { capture: { scale: 1.2 } } },
    });
    const copy = cloneVisualConfig(base);
    copy.renderer.exposure = 2;
    copy.planets.perPlanetOverrides.capture!.scale = 2;
    copy.planets.perPlanetOverrides.other = { scale: 1 };
    expect(base.renderer.exposure).toBe(DEFAULT_VISUAL_CONFIG.renderer.exposure);
    expect(base.planets.perPlanetOverrides.capture!.scale).toBe(1.2);
    expect(base.planets.perPlanetOverrides.other).toBeUndefined();
  });
});

describe("mergeVisualConfig", () => {
  it("merges nested updates and preserves untouched fields", () => {
    const before = JSON.stringify(DEFAULT_VISUAL_CONFIG);
    const next = mergeVisualConfig(DEFAULT_VISUAL_CONFIG, {
      renderer: { exposure: 1.6, bloomEnabled: false },
      camera: { fov: 50 },
    });
    expect(next.renderer.exposure).toBe(1.6);
    expect(next.renderer.bloomEnabled).toBe(false);
    expect(next.renderer.bloomStrength).toBe(DEFAULT_VISUAL_CONFIG.renderer.bloomStrength);
    expect(next.camera.fov).toBe(50);
    expect(next.camera.overviewDistance).toBe(DEFAULT_VISUAL_CONFIG.camera.overviewDistance);
    expect(next.star).toEqual(DEFAULT_VISUAL_CONFIG.star);
    expect(next.lighting).toEqual(DEFAULT_VISUAL_CONFIG.lighting);
    // base is never mutated
    expect(JSON.stringify(DEFAULT_VISUAL_CONFIG)).toBe(before);
  });

  it("ignores explicitly undefined fields instead of blanking them", () => {
    const next = mergeVisualConfig(DEFAULT_VISUAL_CONFIG, { star: { coreBrightness: undefined } });
    expect(next.star.coreBrightness).toBe(DEFAULT_VISUAL_CONFIG.star.coreBrightness);
  });

  it("adds, updates and removes perPlanetOverrides", () => {
    const added = mergeVisualConfig(DEFAULT_VISUAL_CONFIG, {
      planets: {
        fresnelPower: 3.1,
        perPlanetOverrides: {
          capture: { scale: 1.3, atmosphereColor: "#5EB6FF" },
          cinema: { ringBrightness: 0.9 },
        },
      },
    });
    expect(added.planets.fresnelPower).toBe(3.1);
    expect(added.planets.globalScale).toBe(DEFAULT_VISUAL_CONFIG.planets.globalScale);
    expect(added.planets.perPlanetOverrides).toEqual({
      capture: { scale: 1.3, atmosphereColor: "#5EB6FF" },
      cinema: { ringBrightness: 0.9 },
    });

    const updated = mergeVisualConfig(added, {
      planets: { perPlanetOverrides: { capture: { scale: 0.9, accentColor: "#D4FF00" } } },
    });
    expect(updated.planets.perPlanetOverrides.capture).toEqual({
      scale: 0.9,
      atmosphereColor: "#5EB6FF",
      accentColor: "#D4FF00",
    });
    expect(updated.planets.perPlanetOverrides.cinema).toEqual({ ringBrightness: 0.9 });

    const removed = mergeVisualConfig(updated, { planets: { perPlanetOverrides: { cinema: null } } });
    expect(Object.keys(removed.planets.perPlanetOverrides)).toEqual(["capture"]);
    // inputs untouched
    expect(updated.planets.perPlanetOverrides.cinema).toBeDefined();
  });

  it("removing a non-existent override is a no-op", () => {
    const next = mergeVisualConfig(DEFAULT_VISUAL_CONFIG, { planets: { perPlanetOverrides: { ghost: null } } });
    expect(next.planets.perPlanetOverrides).toEqual(DEFAULT_VISUAL_CONFIG.planets.perPlanetOverrides);
  });

  it("rejects out-of-range numeric inputs", () => {
    expect(() => mergeVisualConfig(DEFAULT_VISUAL_CONFIG, { renderer: { bloomThreshold: 4 } })).toThrow();
    expect(() => mergeVisualConfig(DEFAULT_VISUAL_CONFIG, { camera: { fov: -10 } })).toThrow();
    expect(() =>
      mergeVisualConfig(DEFAULT_VISUAL_CONFIG, { planets: { perPlanetOverrides: { capture: { scale: 9 } } } }),
    ).toThrow();
    expect(() =>
      mergeVisualConfig(DEFAULT_VISUAL_CONFIG, {
        planets: { perPlanetOverrides: { capture: { orbitSpeedMultiplier: -1 } } },
      }),
    ).toThrow();
  });

  it("rejects invalid hex colors", () => {
    expect(() => mergeVisualConfig(DEFAULT_VISUAL_CONFIG, { renderer: { backgroundHex: "black" } })).toThrow();
    expect(() => mergeVisualConfig(DEFAULT_VISUAL_CONFIG, { renderer: { backgroundHex: "#FFF" } })).toThrow();
    expect(() =>
      mergeVisualConfig(DEFAULT_VISUAL_CONFIG, {
        planets: { perPlanetOverrides: { capture: { atmosphereColor: "#GGGGGG" } } },
      }),
    ).toThrow();
  });
});

describe("PartialVisualConfigSchema", () => {
  it("accepts deep partials including null overrides", () => {
    expect(
      PartialVisualConfigSchema.safeParse({
        star: { dustBrightness: 1.1 },
        planets: { perPlanetOverrides: { capture: null, cinema: { scale: 1.1 } } },
      }).success,
    ).toBe(true);
    expect(PartialVisualConfigSchema.safeParse({}).success).toBe(true);
  });

  it("rejects invalid partial values", () => {
    expect(PartialVisualConfigSchema.safeParse({ renderer: { exposure: "bright" } }).success).toBe(false);
    expect(
      PartialVisualConfigSchema.safeParse({ planets: { perPlanetOverrides: { capture: { scale: 0.1 } } } }).success,
    ).toBe(false);
  });
});

describe("GET /api/dev/visual-config", () => {
  it("returns the on-disk config and writable flag", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.writable).toBe(false);
    expect(VisualConfigSchema.safeParse(json.config).success).toBe(true);

    vi.stubEnv("NODE_ENV", "development");
    expect((await (await GET()).json()).writable).toBe(true);
  });
});

describe("POST /api/dev/visual-config", () => {
  it.each(["production", "test"])("returns 403 when NODE_ENV=%s", async (env) => {
    vi.stubEnv("NODE_ENV", env);
    const before = fs.readFileSync(CONFIG_PATH, "utf8");
    const res = await POST(postRequest(DEFAULT_VISUAL_CONFIG));
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.error).toBe("Saving visual-config.json is only allowed in development mode.");
    expect(fs.readFileSync(CONFIG_PATH, "utf8")).toBe(before);
  });

  it("returns 400 on invalid payload in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const before = fs.readFileSync(CONFIG_PATH, "utf8");

    const bad = cloneVisualConfig(DEFAULT_VISUAL_CONFIG) as unknown as Record<string, Record<string, unknown>>;
    bad.renderer.exposure = 999;
    const res = await POST(postRequest(bad));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(Array.isArray(json.details)).toBe(true);

    const missingGroup = await POST(postRequest({ renderer: DEFAULT_VISUAL_CONFIG.renderer }));
    expect(missingGroup.status).toBe(400);

    const malformed = await POST(postRequest("{not json"));
    expect(malformed.status).toBe(400);

    expect(fs.readFileSync(CONFIG_PATH, "utf8")).toBe(before);
  });

  it("writes atomically in development and restores cleanly", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const original = fs.readFileSync(CONFIG_PATH, "utf8");
    const tmpBefore = tmpFiles();
    try {
      const updated: VisualConfig = mergeVisualConfig(DEFAULT_VISUAL_CONFIG, {
        renderer: { exposure: 1.5 },
        planets: { perPlanetOverrides: { capture: { scale: 1.25 } } },
      });
      const res = await POST(postRequest(updated));
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json).toEqual({ ok: true, config: updated });

      const written = fs.readFileSync(CONFIG_PATH, "utf8");
      expect(written).toBe(JSON.stringify(updated, null, 2) + "\n");
      expect(VisualConfigSchema.parse(JSON.parse(written))).toEqual(updated);
      expect(tmpFiles()).toEqual(tmpBefore);

      const getJson = await (await GET()).json();
      expect(getJson.config.renderer.exposure).toBe(1.5);
      expect(getJson.config.planets.perPlanetOverrides.capture.scale).toBe(1.25);
    } finally {
      fs.writeFileSync(CONFIG_PATH, original, "utf8");
    }
    expect(fs.readFileSync(CONFIG_PATH, "utf8")).toBe(original);
  });
});

describe("public/assets/universes/manifest.json", () => {
  const rawManifest = fs.readFileSync(MANIFEST_PATH, "utf8");
  const manifest = JSON.parse(rawManifest) as {
    version: number;
    multiverseMapSvg?: string;
    universes: Array<{
      id: string;
      name: string;
      mapSvg?: string;
      planets: Array<{
        id: string;
        name: string;
        sprite: string;
        lods: Record<string, { webp: Record<string, string> }>;
      }>;
    }>;
  };

  function assetPath(url: string): string {
    expect(url.startsWith("/assets/universes/")).toBe(true);
    expect(url.includes("..")).toBe(false);
    return path.join(process.cwd(), "public", ...url.split("/").filter(Boolean));
  }

  function expectNonEmptyFile(url: string) {
    const p = assetPath(url);
    expect(fs.existsSync(p), `missing asset ${url}`).toBe(true);
    expect(fs.statSync(p).size, `empty asset ${url}`).toBeGreaterThan(0);
  }

  it("has a supported schema version", () => {
    expect(manifest.version).toBe(1);
  });

  it("lists universes and planets with unique ids", () => {
    expect(Array.isArray(manifest.universes)).toBe(true);
    expect(manifest.universes.length).toBeGreaterThan(0);
    const universeIds = manifest.universes.map((u) => u.id);
    expect(new Set(universeIds).size).toBe(universeIds.length);
    for (const u of manifest.universes) {
      expect(u.id).toBeTruthy();
      expect(u.name).toBeTruthy();
      expect(Array.isArray(u.planets)).toBe(true);
      expect(u.planets.length).toBeGreaterThan(0);
      const planetIds = u.planets.map((p) => p.id);
      expect(new Set(planetIds).size).toBe(planetIds.length);
    }
  });

  it("every referenced high/medium/low .webp texture and sprite exists with non-zero bytes", () => {
    let checked = 0;
    for (const u of manifest.universes) {
      for (const p of u.planets) {
        expect(p.sprite.endsWith("sprite.webp")).toBe(true);
        expectNonEmptyFile(p.sprite);
        checked++;
        for (const tier of TIERS) {
          const lod = p.lods?.[tier];
          expect(lod, `${u.id}/${p.id} missing ${tier} LOD`).toBeDefined();
          const textures = Object.values(lod.webp ?? {});
          expect(textures.length).toBeGreaterThan(0);
          for (const tex of textures) {
            expect(tex.endsWith(".webp")).toBe(true);
            expectNonEmptyFile(tex);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("includes all 5 Encore Core worlds (01-05) with non-empty sprite.webp icons and map SVGs", () => {
    const core = manifest.universes.find((u) => u.id === "encore-core");
    expect(core).toBeDefined();
    expect(core!.planets.map((p) => p.id)).toEqual([
      "capture",
      "feed",
      "cinema",
      "audio-lab",
      "war-room",
    ]);
    for (const p of core!.planets) {
      expect(p.sprite).toBe(`/assets/universes/encore-core/${p.id}/sprite.webp`);
      expectNonEmptyFile(p.sprite);
    }
    if (manifest.multiverseMapSvg) {
      expectNonEmptyFile(manifest.multiverseMapSvg);
    }
    for (const u of manifest.universes) {
      if (u.mapSvg) {
        expectNonEmptyFile(u.mapSvg);
      }
    }
  });

  it("contains zero forbidden third-party festival branding", () => {
    expect(rawManifest).not.toMatch(/beach,?\s*please/i);
    expect(rawManifest).not.toMatch(/nibiru/i);
  });
});
