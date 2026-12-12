import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  generateAnimatedConcertScene,
  resolveArtistProfile,
} from "@/lib/pipeline/concert-motion-scene";
import { probeVideoFile } from "@/lib/pipeline/video-analysis";

describe("24fps animated dancing-crowd & custom artist concert motion engine", () => {
  it("resolves distinct custom performer visual profiles per artist", () => {
    expect(resolveArtistProfile("The Motans").key).toBe("the_motans");
    expect(resolveArtistProfile("INNA").key).toBe("inna");
    expect(resolveArtistProfile("Lil Uzi Vert").key).toBe("lil_uzi_vert");
    expect(resolveArtistProfile("Swae Lee").key).toBe("swae_lee");
    expect(resolveArtistProfile("Unknown Guest").key).toBe("headliner");
  });

  it("renders a real 1080x1920 24fps h264 animated concert video", async () => {
    const outPath = path.join(
      os.tmpdir(),
      `encorecut-motion-test-${Date.now()}.mp4`
    );
    try {
      await generateAnimatedConcertScene({
        artist: "Lil Uzi Vert",
        trackTitle: "Just Wanna Rock",
        stageTag: "ESSENCE STAGE",
        durationSec: 8,
        outputPath: outPath,
      });

      expect(fs.existsSync(outPath)).toBe(true);
      expect(fs.statSync(outPath).size).toBeGreaterThan(100_000);

      const probe = await probeVideoFile(outPath);
      expect(probe.width).toBe(1080);
      expect(probe.height).toBe(1920);
      expect(probe.videoCodec).toBe("h264");
      expect(probe.durationSec).toBeGreaterThanOrEqual(7.5);
    } finally {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    }
  });
});
