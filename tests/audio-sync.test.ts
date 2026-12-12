import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { alignRawWithStudioPreview } from "@/lib/pipeline/audio-sync";
import { runFfmpegCommand } from "@/lib/pipeline/audio-match";

describe("Acoustic Chromagram + Onset Flux Sync Engine", () => {
  it("recovers exact +4.20s (±0.15s) alignment on seeded concert clips and shifts syncOffsetSec by peakStartSec", async () => {
    const rawPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "raw",
      "the-motans-raw.mp4"
    );
    const studioPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "previews",
      "the-motans.mp3"
    );

    const res = await alignRawWithStudioPreview({
      rawVideoPath: rawPath,
      studioPreviewPath: studioPath,
      desiredPeakStartSec: 1.5,
      desiredPeakEndSec: 12.5,
    });

    expect(res.matched).toBe(true);
    expect(res.status).toBe("locked");
    expect(Math.abs(res.studioAtRaw0Sec - 4.2)).toBeLessThanOrEqual(0.15);
    expect(res.recommendedPeakStartSec).toBeCloseTo(1.5, 1);
    expect(Math.abs(res.syncOffsetSec - (1.5 + 4.2))).toBeLessThanOrEqual(0.2);
    expect(res.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it("locks onto a heavily degraded smartphone-mic recording (bandpass + reverb + crowd noise) at offset > 10s", async () => {
    const studioPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "previews",
      "inna.mp3"
    );
    const noisyRawPath = path.join(
      os.tmpdir(),
      `encorecut-noisy-phone-sync-${Date.now()}.mp4`
    );

    try {
      // Simulate real phone mic concert clip cut from studio +11.40s for 14s
      // with crowd noise, reverb echo, phone bandpass & slight clipping
      await runFfmpegCommand([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=320x568:d=14",
        "-ss",
        "11.4",
        "-t",
        "14",
        "-i",
        studioPath,
        "-f",
        "lavfi",
        "-i",
        "anoisesrc=color=pink:amplitude=0.045:d=14",
        "-filter_complex",
        "[1:a]highpass=f=220,lowpass=f=5200,aecho=0.8:0.75:48|95:0.35|0.22,volume=1.4,alimiter=limit=0.85[live];[live][2:a]amix=inputs=2:duration=first:normalize=0[aout]",
        "-map",
        "0:v",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-c:a",
        "aac",
        "-shortest",
        noisyRawPath,
      ]);

      const res = await alignRawWithStudioPreview({
        rawVideoPath: noisyRawPath,
        studioPreviewPath: studioPath,
        desiredPeakStartSec: 2.0,
        desiredPeakEndSec: 13.0,
      });

      expect(res.matched).toBe(true);
      expect(res.status).toBe("locked");
      expect(Math.abs(res.studioAtRaw0Sec - 11.4)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(res.syncOffsetSec - 13.4)).toBeLessThanOrEqual(0.25);
    } finally {
      if (fs.existsSync(noisyRawPath)) fs.unlinkSync(noisyRawPath);
    }
  });

  it("rejects mismatched songs cleanly as outside_preview_window instead of false-locking", async () => {
    const rawPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "raw",
      "the-motans-raw.mp4"
    );
    const wrongStudioPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "previews",
      "inna.mp3"
    );

    const res = await alignRawWithStudioPreview({
      rawVideoPath: rawPath,
      studioPreviewPath: wrongStudioPath,
      desiredPeakStartSec: 1.0,
      desiredPeakEndSec: 11.0,
    });

    expect(res.matched).toBe(false);
    expect(res.status).toBe("outside_preview_window");
  });

  it("rejects non-overlapping sections of the same song (user Iris finale vs Deezer piano bridge preview)", async () => {
    const irisRaw = path.join(
      process.cwd(),
      "data",
      "runtime",
      "raw",
      "clip_9279ae.mp4"
    );
    const irisPreview = path.join(
      process.cwd(),
      "data",
      "runtime",
      "previews",
      "deezer-iris-de-vei-pleca.mp3"
    );
    if (!fs.existsSync(irisRaw) || !fs.existsSync(irisPreview)) {
      return;
    }

    const res = await alignRawWithStudioPreview({
      rawVideoPath: irisRaw,
      studioPreviewPath: irisPreview,
      desiredPeakStartSec: 10.0,
      desiredPeakEndSec: 21.1,
    });

    expect(res.matched).toBe(false);
    expect(res.status).toBe("outside_preview_window");
  });

  it("clamps peak window inside partial late-preview overlap (>18s offset) without reading past 30s studio EOF", async () => {
    const studioPath = path.join(
      process.cwd(),
      "public",
      "seed",
      "previews",
      "the-motans.mp3"
    );
    const lateClipPath = path.join(
      os.tmpdir(),
      `encorecut-late-overlap-${Date.now()}.mp4`
    );

    try {
      // Build a 14s video whose first 8.5s match studio_t = 21.5s..30.0s, followed by 5.5s of pink noise
      await runFfmpegCommand([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=320x568:d=14",
        "-ss",
        "21.5",
        "-t",
        "8.5",
        "-i",
        studioPath,
        "-f",
        "lavfi",
        "-i",
        "anoisesrc=color=pink:amplitude=0.05:d=5.5",
        "-filter_complex",
        "[1:a]aresample=48000,aformat=channel_layouts=stereo[a1];[2:a]aresample=48000,aformat=channel_layouts=stereo[a2];[a1][a2]concat=n=2:v=0:a=1[aout]",
        "-map",
        "0:v",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-c:a",
        "aac",
        "-shortest",
        lateClipPath,
      ]);

      const res = await alignRawWithStudioPreview({
        rawVideoPath: lateClipPath,
        studioPreviewPath: studioPath,
        desiredPeakStartSec: 4.0,
        desiredPeakEndSec: 14.0,
      });

      expect(res.matched).toBe(true);
      expect(res.status).toBe("locked");
      expect(res.syncOffsetSec).toBeGreaterThan(20.5);
      expect(res.recommendedPeakStartSec).toBeLessThan(1.0);
      expect(res.recommendedPeakEndSec).toBeLessThanOrEqual(8.6);
    } finally {
      if (fs.existsSync(lateClipPath)) fs.unlinkSync(lateClipPath);
    }
  });
});
