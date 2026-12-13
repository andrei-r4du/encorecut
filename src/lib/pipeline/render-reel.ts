import crypto from "node:crypto";
import { withRenderSlot } from "./render-limiter";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KineticCaption } from "@/lib/schema";
import { BRAND_THEME } from "@/lib/brand-theme";
import { runFfmpegCommand } from "./audio-match";
import {
  renderKineticCaptionPng,
  renderStageBadgePng,
} from "./overlay-satori";
import { generateAnimatedConcertScene } from "./concert-motion-scene";
import { resolveConcertStockClips } from "./stock-footage";
import { probeVideoFile } from "./video-analysis";

export type AudioMixMode = "eq_master" | "replace" | "blend";

export interface RenderReelParams {
  rawVideoPath: string;
  studioPreviewPath: string;
  outputPath: string;
  artist: string;
  trackTitle: string;
  stageTag: string;
  peakStartSec: number;
  peakEndSec: number;
  syncOffsetSec: number;
  kineticCaptions: KineticCaption[];
  allowStockBroll?: boolean;
  isUserUpload?: boolean;
  audioMode?: AudioMixMode;
  crowdBedPct?: number;
  audioMastering?: boolean;
  allowShortOverlap?: boolean;
  studioTempoRatio?: number;
  /** Horizontal subject anchor (0.0 = left, 0.5 = center, 1.0 = right) for smart 9:16 cropping */
  cropXRatio?: number;
}

export interface RenderReelOutput {
  outputPath: string;
  durationSec: number;
  audioMode: AudioMixMode;
  crowdBedPct: number;
  masteringChain: string;
  rawMeanDb?: number;
  rawPeakDb?: number;
  masteredMeanDb?: number;
  masteredPeakDb?: number;
  visualSource:
    | "user_upload"
    | "custom_or_stock_multicut"
    | "animated_concert_motion";
}

export async function measureAudioLoudnessDb(
  filePath: string
): Promise<{ meanDb?: number; peakDb?: number }> {
  try {
    const { stderr } = await runFfmpegCommand(
      ["-hide_banner", "-i", filePath, "-af", "volumedetect", "-f", "null", "-"],
      10_000
    );
    const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    return {
      meanDb: meanMatch ? Number(Number(meanMatch[1]).toFixed(1)) : undefined,
      peakDb: maxMatch ? Number(Number(maxMatch[1]).toFixed(1)) : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Builds the real FFmpeg audio processing filtergraph supporting:
 * - Mode A (`eq_master`): Keeps uploaded clip's real original audio and runs full rescue EQ + mastering
 *   (highpass=45Hz, lowpass=16.5kHz, 320Hz mud cut, 4.5kHz sibilance cut, 10kHz clarity lift, acompressor, loudnorm -14 LUFS, alimiter).
 * - Mode B (`replace` / `blend`): Replaces raw audio with detected/searched studio master track,
 *   optionally mixing a low crowd-bed (0%–25% via normalize=0), mastered through acompressor + loudnorm + alimiter.
 */
export function buildAudioFilterGraph(params: {
  hasRawAudio: boolean;
  hasStudioAudio?: boolean;
  durationSec?: number;
  studioInputIdx?: number;
  audioMode?: AudioMixMode;
  crowdBedPct?: number;
  audioMastering?: boolean;
  studioTempoRatio?: number;
}): { filters: string[]; masteringChain: string; resolvedCrowdBedPct: number } {
  const mode: AudioMixMode =
    params.audioMode === "eq_master" ||
    params.audioMode === "replace" ||
    params.audioMode === "blend"
      ? params.audioMode
      : "blend";
  const mastering = params.audioMastering !== false;
  const hasStudioAudio = params.hasStudioAudio !== false;
  const studioIdx = params.studioInputIdx ?? 1;
  const safeDur = Math.max(0.5, Number((params.durationSec ?? 12).toFixed(2)));
  const tempoRatio =
    typeof params.studioTempoRatio === "number" &&
    Number.isFinite(params.studioTempoRatio) &&
    params.studioTempoRatio >= 0.85 &&
    params.studioTempoRatio <= 1.15 &&
    Math.abs(params.studioTempoRatio - 1) >= 0.01
      ? params.studioTempoRatio
      : null;
  const tempoFilter = tempoRatio ? `atempo=${tempoRatio.toFixed(4)},` : "";

  // Emergency fallback: neither raw video nor studio preview has a valid audio stream
  if (!params.hasRawAudio && !hasStudioAudio) {
    return {
      filters: [
        `anullsrc=r=48000:cl=stereo,atrim=0:${safeDur},asetpts=PTS-STARTPTS[aout]`,
      ],
      masteringChain: "anullsrc_silence_fallback",
      resolvedCrowdBedPct: 0,
    };
  }

  // Mode A: Rescue & EQ Original Audio (never mutes or overwrites original track)
  // Also acts as safe fallback when studio preview audio is unavailable but raw audio exists.
  if ((mode === "eq_master" || !hasStudioAudio) && params.hasRawAudio) {
    const eqRescueChain =
      "highpass=f=45,lowpass=f=16500,equalizer=f=320:t=q:w=1.2:g=-4.5,equalizer=f=4500:t=q:w=1.8:g=-3.5,equalizer=f=10000:t=q:w=1.2:g=2.0,acompressor=threshold=-18dB:ratio=3:attack=12:release=180:makeup=2.5,loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.95";
    return {
      filters: [
        `[0:a]aresample=48000,aformat=channel_layouts=stereo,${eqRescueChain}[aout]`,
      ],
      masteringChain:
        "highpass+lowpass+eq(320Hz,-4.5dB;4.5kHz,-3.5dB;10kHz,+2dB)+acompressor+loudnorm+alimiter",
      resolvedCrowdBedPct: 100,
    };
  }

  // Mode B: Studio Replacement (optional 0%–25% crowd bed)
  const rawPct =
    typeof params.crowdBedPct === "number" && Number.isFinite(params.crowdBedPct)
      ? Math.max(0, Math.min(25, Math.round(params.crowdBedPct)))
      : mode === "blend"
        ? 18
        : 0;

  const masterFilters = mastering
    ? "highpass=f=35,acompressor=threshold=-16dB:ratio=2.5:attack=15:release=180:makeup=1.5,loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.95"
    : "alimiter=limit=0.95";
  const masteringChain = mastering
    ? "highpass+acompressor+loudnorm+alimiter"
    : "alimiter";

  if (rawPct <= 0 || !params.hasRawAudio) {
    return {
      filters: [
        `[${studioIdx}:a]${tempoFilter}aresample=48000,aformat=channel_layouts=stereo,volume=1.0,${masterFilters}[aout]`,
      ],
      masteringChain,
      resolvedCrowdBedPct: 0,
    };
  }

  const crowdVol = (rawPct / 100).toFixed(2);
  return {
    filters: [
      `[0:a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=120,lowpass=f=7500,volume=${crowdVol}[crowd]`,
      `[${studioIdx}:a]${tempoFilter}aresample=48000,aformat=channel_layouts=stereo,volume=1.0[studio]`,
      `[crowd][studio]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,${masterFilters}[aout]`,
    ],
    masteringChain,
    resolvedCrowdBedPct: rawPct,
  };
}

export async function renderVerticalReel(
  params: RenderReelParams
): Promise<RenderReelOutput> {
  return withRenderSlot(() => renderVerticalReelNow(params));
}

async function renderVerticalReelNow(
  params: RenderReelParams
): Promise<RenderReelOutput> {
  const {
    rawVideoPath,
    studioPreviewPath,
    outputPath,
    artist,
    trackTitle,
    stageTag,
    peakStartSec,
    peakEndSec,
    syncOffsetSec,
    kineticCaptions,
    allowStockBroll = false,
    isUserUpload = false,
    audioMode = "blend",
    crowdBedPct,
    audioMastering = true,
    allowShortOverlap = false,
    studioTempoRatio,
    cropXRatio = 0.5,
  } = params;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const [probe, studioProbe] = await Promise.all([
    probeVideoFile(rawVideoPath),
    // Probe failure on an existing-but-undecodable preview must NOT pretend the
    // file is healthy (hasAudio: true would feed a dead input to ffmpeg and hard
    // fail the render): treat it as unusable so the raw-EQ fallback kicks in.
    probeVideoFile(studioPreviewPath).catch(() => ({
      durationSec: 30,
      width: 0,
      height: 0,
      hasVideo: false,
      hasAudio: false,
      videoCodec: "",
      audioCodec: null,
    })),
  ]);

  const hasStudioAudio =
    Boolean(studioPreviewPath && fs.existsSync(studioPreviewPath)) &&
    studioProbe.hasAudio;

  const rawDuration = Math.max(0.5, probe.durationSec);
  const studioDuration = Math.max(2, studioProbe.durationSec || 30);
  const startSec =
    rawDuration <= 10.5
      ? 0
      : Math.max(0, Math.min(peakStartSec, Math.max(0, rawDuration - 2)));
  const requestedSpan = Math.min(rawDuration, peakEndSec) - startSec;
  const clipDuration =
    rawDuration <= 10.5
      ? Number(Math.max(0.5, rawDuration - startSec).toFixed(2))
      : allowShortOverlap && requestedSpan >= 4.5 && requestedSpan < 10
        ? Number(requestedSpan.toFixed(2))
        : Number(
            Math.min(
              28,
              Math.max(10, requestedSpan),
              // Never read past the end of the raw source: a peak near EOF must
              // not produce a 10s window with only ~5s of actual source (ffmpeg
              // would truncate the output while captions/motion assume full length).
              Math.max(0.5, rawDuration - startSec)
            ).toFixed(2)
          );

  // Source video priority order:
  // (1) user-uploaded MP4 -> (2) custom-concert-clips/*.mp4 -> (3) data/runtime/stock/*.mp4
  // -> (4) 24fps animated dancing-crowd + custom artist motion-graphics concert scene
  const stockClips =
    !isUserUpload && allowStockBroll
      ? await resolveConcertStockClips({ artistHint: artist, limit: 3 })
      : [];

  let motionFallbackPath: string | null = null;
  if (!isUserUpload && allowStockBroll && stockClips.length === 0) {
    motionFallbackPath = await generateAnimatedConcertScene({
      artist,
      trackTitle,
      stageTag,
      durationSec: Math.max(12, Math.ceil(clipDuration) + 1),
    });
  }

  const tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `encorecut-render-${crypto.randomBytes(3).toString("hex")}-`)
  );

  try {
    // 1. Render persistent safe-zone badge PNG via Satori + Resvg
    const badgePath = path.join(tempDir, "badge.png");
    await renderStageBadgePng({
      artist,
      trackTitle,
      stageTag,
      outputPath: badgePath,
      badgePillText:
        audioMode === "eq_master" ? "LIVE EQ MASTERED" : "STUDIO SYNCED",
    });

    // 2. Render timed kinetic lyric cards (up to 4) strictly inside Y: 1350..1490
    const usableCaptions = kineticCaptions
      .slice(0, 4)
      .filter((c) => c.start_sec < clipDuration - 0.35);
    const captionPngs: Array<{ path: string; start: number; end: number }> = [];

    for (let i = 0; i < usableCaptions.length; i++) {
      const cap = usableCaptions[i];
      const capStart = Number(Math.max(0.2, cap.start_sec).toFixed(2));
      const capEnd = Number(
        Math.min(
          clipDuration - 0.15,
          Math.max(capStart + 0.6, cap.end_sec)
        ).toFixed(2)
      );
      if (capEnd <= capStart + 0.1) continue;
      const capPath = path.join(tempDir, `caption-${i}.png`);
      await renderKineticCaptionPng({
        caption: cap,
        accentColor: i % 2 === 0 ? BRAND_THEME.volt : BRAND_THEME.coral,
        outputPath: capPath,
      });
      captionPngs.push({
        path: capPath,
        start: capStart,
        end: capEnd,
      });
    }

    const safeOffset = Math.max(
      0,
      Math.min(Math.max(0, studioDuration - 1), syncOffsetSec)
    );
    const tempoScale =
      typeof studioTempoRatio === "number" &&
      Number.isFinite(studioTempoRatio) &&
      studioTempoRatio >= 0.85 &&
      studioTempoRatio <= 1.15
        ? studioTempoRatio
        : 1;
    const studioReadDur = Number((clipDuration * tempoScale + 0.25).toFixed(2));
    const args: string[] = [
      "-y",
      "-ss",
      String(startSec),
      "-t",
      String(clipDuration),
      "-i",
      rawVideoPath,
    ];

    let nextInputIdx = 1;
    let studioInputIdx: number | undefined;
    if (hasStudioAudio) {
      studioInputIdx = nextInputIdx++;
      args.push(
        "-stream_loop",
        "-1",
        "-ss",
        String(safeOffset),
        "-t",
        String(studioReadDur),
        "-i",
        studioPreviewPath
      );
    }

    const badgeInputIdx = nextInputIdx++;
    args.push("-i", badgePath);

    const captionStartInputIdx = nextInputIdx;
    for (const cap of captionPngs) {
      nextInputIdx++;
      args.push("-i", cap.path);
    }

    const stockStartInputIdx = nextInputIdx;
    const useStockMultiCut = stockClips.length > 0;
    const useMotionScene = !useStockMultiCut && Boolean(motionFallbackPath);
    const stockCutDur = useStockMultiCut
      ? Number((clipDuration / (stockClips.length + 1)).toFixed(2))
      : 0;

    if (useStockMultiCut) {
      for (const sc of stockClips) {
        args.push(
          "-stream_loop",
          "-1",
          "-t",
          String(stockCutDur),
          "-i",
          sc.filePath
        );
      }
    } else if (useMotionScene && motionFallbackPath) {
      args.push(
        "-stream_loop",
        "-1",
        "-t",
        String(clipDuration),
        "-i",
        motionFallbackPath
      );
    }

    const filterParts: string[] = [];

    if (useStockMultiCut) {
      // Priority 2/3: Multi-cut edit weaving real custom/stock concert footage + raw stage clip
      const segLabels: string[] = [];
      for (let s = 0; s < stockClips.length; s++) {
        const idx = stockStartInputIdx + s;
        filterParts.push(
          `[${idx}:v]scale=1140:2026:force_original_aspect_ratio=increase,crop=1080:1920:x='(iw-1080)/2+16*sin(t*1.1)':y='(ih-1920)/2+18*cos(t*0.9)',setsar=1,fps=24,format=yuv420p,eq=contrast=1.06:saturation=1.12,setpts=PTS-STARTPTS[stk${s}]`
        );
        segLabels.push(`[stk${s}]`);
      }
      filterParts.push(
        `[0:v]trim=0:${stockCutDur},scale=1140:2026:force_original_aspect_ratio=increase,crop=1080:1920:x='(iw-1080)/2+14*sin(t*1.2)':y='(ih-1920)/2+16*cos(t*1.0)',setsar=1,fps=24,format=yuv420p,eq=contrast=1.06:saturation=1.12,setpts=PTS-STARTPTS[stkraw]`
      );
      segLabels.push("[stkraw]");
      filterParts.push(
        `${segLabels.join("")}concat=n=${segLabels.length}:v=1:a=0[vbase]`
      );
    } else if (useMotionScene) {
      // Priority 4: 24fps beat-reactive animated artist + dancing crowd concert motion-graphic scene
      filterParts.push(
        `[${stockStartInputIdx}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=24,format=yuv420p,eq=contrast=1.05:saturation=1.10[vbase]`
      );
    } else {
      // Priority 1: Real concert MP4 with subject-centered 9:16 smart crop, gentle handheld polish & broadcast grade
      const clampedX = Math.max(
        0.1,
        Math.min(0.9, Number.isFinite(cropXRatio) ? cropXRatio : 0.5)
      ).toFixed(3);
      filterParts.push(
        `[0:v]scale=1136:2020:force_original_aspect_ratio=increase,crop=1080:1920:x='max(0,min(iw-1080,(iw-1080)*${clampedX}+10*sin(t*0.85)))':y='max(0,min(ih-1920,(ih-1920)*0.42+10*cos(t*0.75)))',setsar=1,fps=24,format=yuv420p,eq=contrast=1.08:saturation=1.14:brightness=0.01,unsharp=3:3:0.45:3:3:0.0[vbase]`
      );
    }

    // Persistent safe-zone badge overlay
    filterParts.push(`[vbase][${badgeInputIdx}:v]overlay=0:0[v0]`);

    // Timed kinetic caption overlays strictly inside 870x1360 safe zone
    let prevLabel = "v0";
    for (let i = 0; i < captionPngs.length; i++) {
      const inputIdx = captionStartInputIdx + i;
      const nextLabel = `v${i + 1}`;
      const { start, end } = captionPngs[i];
      filterParts.push(
        `[${prevLabel}][${inputIdx}:v]overlay=0:0:enable='between(t,${start},${end})'[${nextLabel}]`
      );
      prevLabel = nextLabel;
    }

    // Audio mix & broadcast mastering chain (eq_master rescue vs replace+crowd-bed + mastering)
    const audioGraph = buildAudioFilterGraph({
      hasRawAudio: probe.hasAudio,
      hasStudioAudio,
      durationSec: clipDuration,
      studioInputIdx,
      audioMode,
      crowdBedPct,
      audioMastering,
      studioTempoRatio,
    });
    filterParts.push(...audioGraph.filters);

    args.push(
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      `[${prevLabel}]`,
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-threads",
      "0",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      outputPath
    );

    await runFfmpegCommand(args, 90_000);

    const [rawLoudness, masteredLoudness] = await Promise.all([
      probe.hasAudio
        ? measureAudioLoudnessDb(rawVideoPath)
        : Promise.resolve<{ meanDb?: number; peakDb?: number }>({}),
      measureAudioLoudnessDb(outputPath),
    ]);

    return {
      outputPath,
      durationSec: clipDuration,
      audioMode,
      crowdBedPct: audioGraph.resolvedCrowdBedPct,
      masteringChain: audioGraph.masteringChain,
      rawMeanDb: rawLoudness.meanDb,
      rawPeakDb: rawLoudness.peakDb,
      masteredMeanDb: masteredLoudness.meanDb,
      masteredPeakDb: masteredLoudness.peakDb,
      visualSource: isUserUpload
        ? "user_upload"
        : useStockMultiCut
          ? "custom_or_stock_multicut"
          : "animated_concert_motion",
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
