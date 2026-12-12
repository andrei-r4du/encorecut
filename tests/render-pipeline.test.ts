import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAudioFilterGraph,
  renderVerticalReel,
} from "@/lib/pipeline/render-reel";
import { probeVideoFile } from "@/lib/pipeline/video-analysis";

describe("End-to-end Satori + Resvg + FFmpeg 9:16 vertical reel render", () => {
  it("renders a real 1080x1920 h264/aac MP4 (>= 8s) from a seeded raw concert clip", async () => {
    const rawPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "raw",
      "coldplay-viva-la-vida-raw.mp4"
    );
    const studioPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "previews",
      "coldplay-viva-la-vida.mp3"
    );
    const outPath = path.join(
      os.tmpdir(),
      `encorecut-e2e-test-${Date.now()}.mp4`
    );

    try {
      const result = await renderVerticalReel({
        rawVideoPath: rawPath,
        studioPreviewPath: studioPath,
        outputPath: outPath,
        artist: "Coldplay",
        trackTitle: "Viva La Vida",
        stageTag: "WEMBLEY STADIUM",
        peakStartSec: 1.0,
        peakEndSec: 11.5,
        syncOffsetSec: 1.0,
        kineticCaptions: [
          {
            start_sec: 0.5,
            end_sec: 3.5,
            text: "TOATA MAREA NEAGRA CANTA CU NOI",
            highlight_word: "MAREA",
          },
          {
            start_sec: 3.8,
            end_sec: 7.2,
            text: "WEEKEND PE LITORAL PANA IN ZORI",
            highlight_word: "LITORAL",
          },
        ],
      });

      expect(fs.existsSync(result.outputPath)).toBe(true);
      expect(fs.statSync(result.outputPath).size).toBeGreaterThan(50_000);
      expect(typeof result.rawMeanDb).toBe("number");
      expect(typeof result.masteredMeanDb).toBe("number");

      const probe = await probeVideoFile(result.outputPath);
      expect(probe.width).toBe(1080);
      expect(probe.height).toBe(1920);
      expect(probe.videoCodec).toBe("h264");
      expect(probe.hasAudio).toBe(true);
      expect(probe.audioCodec).toBe("aac");
      expect(probe.durationSec).toBeGreaterThanOrEqual(8);
    } finally {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    }
  });

  it("builds real FFmpeg mastering filtergraph (highpass, acompressor, loudnorm, alimiter) for blend and replace modes", () => {
    const blend = buildAudioFilterGraph({
      hasRawAudio: true,
      audioMode: "blend",
      audioMastering: true,
    });
    const blendStr = blend.filters.join(";");
    expect(blendStr).toContain("amix=inputs=2:duration=first:dropout_transition=0:normalize=0");
    expect(blendStr).toContain("highpass=");
    expect(blendStr).toContain("acompressor=");
    expect(blendStr).toContain("loudnorm=");
    expect(blendStr).toContain("alimiter=");

    const replace = buildAudioFilterGraph({
      hasRawAudio: true,
      audioMode: "replace",
      audioMastering: true,
      studioTempoRatio: 1.02,
    });
    const replaceStr = replace.filters.join(";");
    expect(replaceStr).not.toContain("amix=");
    expect(replaceStr).toContain("[1:a]");
    expect(replaceStr).toContain("atempo=1.0200");
    expect(replaceStr).toContain("highpass=");
    expect(replaceStr).toContain("acompressor=");
    expect(replaceStr).toContain("loudnorm=");
    expect(replaceStr).toContain("alimiter=");
  });

  it("renders a real 1080x1920 h264/aac MP4 in 100% studio replace + mastering mode", async () => {
    const rawPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "raw",
      "coldplay-viva-la-vida-raw.mp4"
    );
    const studioPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "previews",
      "coldplay-viva-la-vida.mp3"
    );
    const outPath = path.join(
      os.tmpdir(),
      `encorecut-replace-test-${Date.now()}.mp4`
    );

    try {
      const result = await renderVerticalReel({
        rawVideoPath: rawPath,
        studioPreviewPath: studioPath,
        outputPath: outPath,
        artist: "Coldplay",
        trackTitle: "Viva La Vida",
        stageTag: "WEMBLEY STADIUM",
        peakStartSec: 1.0,
        peakEndSec: 11.0,
        syncOffsetSec: 1.0,
        audioMode: "replace",
        audioMastering: true,
        kineticCaptions: [],
      });

      expect(result.audioMode).toBe("replace");
      expect(result.masteringChain).toBe("highpass+acompressor+loudnorm+alimiter");
      expect(fs.existsSync(result.outputPath)).toBe(true);

      const probe = await probeVideoFile(result.outputPath);
      expect(probe.width).toBe(1080);
      expect(probe.height).toBe(1920);
      expect(probe.videoCodec).toBe("h264");
      expect(probe.hasAudio).toBe(true);
      expect(probe.audioCodec).toBe("aac");
      expect(probe.durationSec).toBeGreaterThanOrEqual(8);
    } finally {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    }
  });

  it("builds eq_master rescue EQ chain (highpass, lowpass, mud/sibilance EQ cuts, acompressor, loudnorm, alimiter) and renders real MP4", async () => {
    const eqGraph = buildAudioFilterGraph({
      hasRawAudio: true,
      audioMode: "eq_master",
      audioMastering: true,
    });
    const eqStr = eqGraph.filters.join(";");
    expect(eqStr).toContain("[0:a]");
    expect(eqStr).not.toContain("[1:a]");
    expect(eqStr).toContain("highpass=f=45");
    expect(eqStr).toContain("lowpass=f=16500");
    expect(eqStr).toContain("equalizer=f=320");
    expect(eqStr).toContain("equalizer=f=4500");
    expect(eqStr).toContain("acompressor=");
    expect(eqStr).toContain("loudnorm=");
    expect(eqStr).toContain("alimiter=");

    const replaceWithBed = buildAudioFilterGraph({
      hasRawAudio: true,
      audioMode: "replace",
      crowdBedPct: 12,
      audioMastering: true,
    });
    expect(replaceWithBed.resolvedCrowdBedPct).toBe(12);
    expect(replaceWithBed.filters.join(";")).toContain("volume=0.12");
    expect(replaceWithBed.filters.join(";")).toContain("normalize=0");

    const rawPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "raw",
      "coldplay-viva-la-vida-raw.mp4"
    );
    const studioPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "previews",
      "coldplay-viva-la-vida.mp3"
    );
    const outPath = path.join(
      os.tmpdir(),
      `encorecut-eq-master-test-${Date.now()}.mp4`
    );

    try {
      const result = await renderVerticalReel({
        rawVideoPath: rawPath,
        studioPreviewPath: studioPath,
        outputPath: outPath,
        artist: "Daft Punk",
        trackTitle: "One More Time",
        stageTag: "MAIN STAGE",
        peakStartSec: 1.0,
        peakEndSec: 11.0,
        syncOffsetSec: 2.0,
        audioMode: "eq_master",
        audioMastering: true,
        kineticCaptions: [],
      });

      expect(result.audioMode).toBe("eq_master");
      expect(fs.existsSync(result.outputPath)).toBe(true);

      const probe = await probeVideoFile(result.outputPath);
      expect(probe.width).toBe(1080);
      expect(probe.height).toBe(1920);
      expect(probe.videoCodec).toBe("h264");
      expect(probe.hasAudio).toBe(true);
      expect(probe.audioCodec).toBe("aac");
      expect(probe.durationSec).toBeGreaterThanOrEqual(8);
    } finally {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    }
  });
});
