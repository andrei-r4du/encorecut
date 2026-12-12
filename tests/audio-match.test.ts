import crypto from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseFilenameTrackHint,
  runAudioMatch,
  shouldTriggerHybridFallback,
  signAcrCloudRequest,
} from "@/lib/pipeline/audio-match";

describe("ACRCloud HMAC-SHA1 signing & <0.70 hybrid fallback routing", () => {
  it("generates exact RFC HMAC-SHA1 base64 signature for ACRCloud /v1/identify", () => {
    const accessKey = "test_access_key_2027";
    const accessSecret = "super_secret_festival_key";
    const timestamp = 1799999999;

    const expectedStringToSign =
      "POST\n/v1/identify\ntest_access_key_2027\naudio\n1\n1799999999";
    const expectedSig = crypto
      .createHmac("sha1", accessSecret)
      .update(Buffer.from(expectedStringToSign, "utf-8"))
      .digest("base64");

    const actualSig = signAcrCloudRequest(accessKey, accessSecret, timestamp);
    expect(actualSig).toBe(expectedSig);
  });

  it("enforces the <0.70 hybrid confidence gate", () => {
    expect(shouldTriggerHybridFallback(null)).toBe(true);
    expect(shouldTriggerHybridFallback(undefined)).toBe(true);
    expect(shouldTriggerHybridFallback(0.69)).toBe(true);
    expect(shouldTriggerHybridFallback(0.42)).toBe(true);
    expect(shouldTriggerHybridFallback(0.7)).toBe(false);
    expect(shouldTriggerHybridFallback(0.91)).toBe(false);
  });

  it("resolves deterministic timetable fallback + local 30s studio preview offline", async () => {
    const prevOffline = process.env.ENCORECUT_OFFLINE;
    process.env.ENCORECUT_OFFLINE = "1";
    try {
      const sampleRaw = path.join(
        process.cwd(),
        "public",
        "seed",
        "raw",
        "coldplay-viva-la-vida-raw.mp4"
      );
      const res = await runAudioMatch({
        rawVideoPath: sampleRaw,
        stageQr: "main_stage_beach_please",
        sampleSlotId: "slot_coldplay_viva",
      });

      expect(res.match_method).toBe("deepgram_timetable_fallback");
      expect(res.artist).toBe("Coldplay");
      expect(res.sync_offset_sec).toBeGreaterThanOrEqual(0);
      expect(res.studio_preview_url).toMatch(/^\/api\/media\/previews\//);
    } finally {
      if (prevOffline === undefined) delete process.env.ENCORECUT_OFFLINE;
      else process.env.ENCORECUT_OFFLINE = prevOffline;
    }
  });

  it("supports zero-account timetable track picker & manual override without any API keys", async () => {
    const prevOffline = process.env.ENCORECUT_OFFLINE;
    process.env.ENCORECUT_OFFLINE = "1";
    try {
      const sampleRaw = path.join(
        process.cwd(),
        "public",
        "seed",
        "raw",
        "coldplay-viva-la-vida-raw.mp4"
      );

      const pickerRes = await runAudioMatch({
        rawVideoPath: sampleRaw,
        stageQr: "main_stage",
        overrideSlotId: "slot_dua_lipa_houdini",
      });
      expect(pickerRes.artist).toBe("Dua Lipa");
      expect(pickerRes.track_title).toBe("Houdini");
      expect(pickerRes.adapters.audio).toBe("manual_override");
      expect(pickerRes.studio_preview_url).toMatch(/^\/api\/media\/previews\//);

      const customRes = await runAudioMatch({
        rawVideoPath: sampleRaw,
        stageQr: "main_stage",
        overrideArtist: "Queen",
        overrideTrackTitle: "Bohemian Rhapsody",
      });
      expect(customRes.artist).toBe("Queen");
      expect(customRes.track_title).toBe("Bohemian Rhapsody");
      expect(customRes.adapters.audio).toBe("manual_override");
    } finally {
      if (prevOffline === undefined) delete process.env.ENCORECUT_OFFLINE;
      else process.env.ENCORECUT_OFFLINE = prevOffline;
    }
  });

  it("extracts arbitrary non-preset artist/song cues from filenames and ignores generic camera names", () => {
    const parsed = parseFilenameTrackHint("Daft Punk - One More Time (Live Phone).mp4");
    expect(parsed?.artist).toBe("Daft Punk");
    expect(parsed?.trackTitle).toBe("One More Time");

    const underscoreParsed = parseFilenameTrackHint("the_weeknd_-_blinding_lights_raw.mp4");
    expect(underscoreParsed?.artist).toBe("the weeknd");
    expect(underscoreParsed?.trackTitle).toBe("blinding lights");

    expect(parseFilenameTrackHint("IMG_4821.mp4")).toBeNull();
    expect(parseFilenameTrackHint("PXL_20270708_211022.mp4")).toBeNull();
    expect(
      parseFilenameTrackHint("WhatsApp Video 2025-08-15 at 22.14.30.mp4")
    ).toBeNull();
    expect(parseFilenameTrackHint("ScreenRecording_08-15-2026.mov")).toBeNull();
  });
});
