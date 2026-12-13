import { spawn } from "node:child_process";
import {
  buildSponsorDetections,
  type RawSponsorReport,
  type SponsorAppearance,
  type SponsorSource,
} from "@/lib/sponsors";
import crypto from "node:crypto";
import fs from "node:fs";
import {
  GoogleGenAI,
  Type,
  createPartFromUri,
  createUserContent,
} from "@google/genai";
import { resolveFfmpegBinaries } from "@/lib/ffmpeg/binaries";
import {
  assertSafeFfmpegPath,
  FFMPEG_SAFE_PROTOCOL_WHITELIST,
} from "@/lib/ffmpeg/security";
import type {
  CrowdSentiment,
  DetectedSponsor,
  KineticCaption,
} from "@/lib/schema";
import {
  getSlotById,
  getSlotByStageQr,
  type TimetableSlot,
} from "@/lib/timetable";
import { runFfmpegCommand } from "./audio-match";
import { FESTIVAL_SPONSORS } from "@/lib/schema";

export interface VideoAnalysisResult {
  peak_start_sec: number;
  peak_end_sec: number;
  viral_score: number;
  brand_safe: boolean;
  crowd_sentiment: CrowdSentiment;
  detected_sponsors: DetectedSponsor[];
  /** Intervals in which each detected brand is visible (empty unless measured). */
  sponsor_appearances: SponsorAppearance[];
  sponsor_source: SponsorSource;
  kinetic_captions: KineticCaption[];
  detected_artist?: string;
  detected_track_title?: string;
  duration_sec: number;
  adapter: "gemini_live" | "ffprobe_astats_fallback";
}

export interface MediaProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string | null;
  formatName?: string;
}

const analysisCache = new Map<string, VideoAnalysisResult>();
const ANALYSIS_CACHE_MAX = 32;

// Simple LRU: re-inserting on access moves the key to the newest position,
// eviction drops the oldest entry so the map cannot grow without bound.
function analysisCacheSet(key: string, value: VideoAnalysisResult): void {
  analysisCache.delete(key);
  analysisCache.set(key, value);
  if (analysisCache.size > ANALYSIS_CACHE_MAX) {
    const oldestKey = analysisCache.keys().next().value;
    if (oldestKey !== undefined) analysisCache.delete(oldestKey);
  }
}

export function probeVideoFile(filePath: string): Promise<MediaProbeInfo> {
  const { ffprobe } = resolveFfmpegBinaries();
  const safePath = assertSafeFfmpegPath(filePath);
  const MAX_PROBE_BYTES = 2 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const proc = spawn(
      ffprobe,
      [
        "-v",
        "quiet",
        "-protocol_whitelist",
        FFMPEG_SAFE_PROTOCOL_WHITELIST,
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        safePath,
      ],
      { windowsHide: true, shell: false }
    );
    let stdout = "";
    let stderr = "";
    let overflowed = false;
    proc.stdout.on("data", (d: Buffer) => {
      if (stdout.length + d.length > MAX_PROBE_BYTES) {
        overflowed = true;
        proc.kill("SIGKILL");
        return;
      }
      stdout += d.toString("utf-8");
    });
    proc.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 64 * 1024) {
        stderr += d.toString("utf-8");
      }
    });
    // Mirror runFfprobeJson: a wedged probe on a corrupt/truncated upload must not
    // hang the whole submission (and its HTTP request) indefinitely.
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error("ffprobe timed out"));
    }, 10_000);
    const finish = () => clearTimeout(timer);
    proc.on("error", (err) => {
      finish();
      reject(err);
    });
    proc.on("close", (code) => {
      finish();
      if (overflowed) {
        reject(new Error("ffprobe output exceeded size limit"));
        return;
      }
      if (code !== 0) {
        reject(new Error(`ffprobe failed (${code}): ${stderr.slice(-300)}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as {
          format?: { duration?: string; format_name?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            duration?: string;
          }>;
        };
        const vStream = parsed.streams?.find((s) => s.codec_type === "video");
        const aStream = parsed.streams?.find((s) => s.codec_type === "audio");
        const rawDur = Number(
          parsed.format?.duration ?? vStream?.duration ?? "12"
        );
        const durationSec =
          Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 12;
        resolve({
          durationSec,
          width: vStream?.width ?? 1080,
          height: vStream?.height ?? 1920,
          hasVideo: Boolean(vStream),
          hasAudio: Boolean(aStream),
          videoCodec: vStream?.codec_name ?? "h264",
          audioCodec: aStream?.codec_name ?? null,
          formatName: parsed.format?.format_name ?? "",
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function clampPeakWindow(
  rawStart: number,
  rawEnd: number,
  durationSec: number
): { start: number; end: number } {
  const total = Math.max(0.5, durationSec);
  if (total <= 10.5) {
    return { start: 0, end: Number(total.toFixed(2)) };
  }
  const start = Math.max(0, Math.min(rawStart, total - 10));
  const desiredLen = Math.min(28, Math.max(10, rawEnd - start));
  const end = Math.min(total, start + desiredLen);
  const adjustedStart = Math.max(0, end - desiredLen);
  return {
    start: Number(adjustedStart.toFixed(2)),
    end: Number(end.toFixed(2)),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isModelNotFoundError(err: unknown): boolean {
  const msg = String(err ?? "").toLowerCase();
  return (
    msg.includes("404") ||
    msg.includes("not found") ||
    msg.includes("not_found") ||
    msg.includes("is not found for api version")
  );
}

function isTransientUnavailableError(err: unknown): boolean {
  const msg = String(err ?? "").toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("unavailable") ||
    msg.includes("overloaded") ||
    msg.includes("high demand")
  );
}

const GEMINI_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    peak_start_sec: { type: Type.NUMBER },
    peak_end_sec: { type: Type.NUMBER },
    viral_score: { type: Type.INTEGER },
    brand_safe: { type: Type.BOOLEAN },
    crowd_sentiment: {
      type: Type.STRING,
      enum: ["euphoric", "high_energy", "chill"],
    },
    detected_sponsors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          brand: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          appearances: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                start_sec: { type: Type.NUMBER },
                end_sec: { type: Type.NUMBER },
              },
              required: ["start_sec", "end_sec"],
            },
          },
        },
        required: ["brand", "confidence", "appearances"],
      },
    },
    kinetic_captions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          start_sec: { type: Type.NUMBER },
          end_sec: { type: Type.NUMBER },
          text: { type: Type.STRING },
          highlight_word: { type: Type.STRING },
        },
        required: ["start_sec", "end_sec", "text", "highlight_word"],
      },
    },
    detected_artist: { type: Type.STRING },
    detected_track_title: { type: Type.STRING },
  },
  required: [
    "peak_start_sec",
    "peak_end_sec",
    "viral_score",
    "brand_safe",
    "crowd_sentiment",
    "detected_sponsors",
    "kinetic_captions",
  ],
};

async function tryGeminiAnalysis(
  rawVideoPath: string,
  probe: MediaProbeInfo,
  slot: TimetableSlot,
  isUserUpload = false
): Promise<VideoAnalysisResult | null> {
  if (!process.env.GEMINI_API_KEY?.trim()) return null;

  const ai = new GoogleGenAI({});
  const primaryModel = process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash";
  let uploadedName: string | undefined;

  try {
    const uploaded = await ai.files.upload({
      file: rawVideoPath,
      config: { mimeType: "video/mp4" },
    });
    uploadedName = uploaded.name;

    if (!uploaded.name) return null;

    // Poll PROCESSING -> ACTIVE every 1.5s up to 20s
    const startPoll = Date.now();
    let currentFile = uploaded;
    while (currentFile.state === "PROCESSING") {
      if (Date.now() - startPoll > 20_000) {
        return null;
      }
      await sleep(1500);
      currentFile = await ai.files.get({ name: uploaded.name });
    }

    if (currentFile.state !== "ACTIVE" || !currentFile.uri) {
      return null;
    }

    const prompt = [
      isUserUpload
        ? `Analyze this ${probe.durationSec.toFixed(1)}s user-uploaded live concert clip objectively from its audio and visuals.`
        : `Analyze this ${probe.durationSec.toFixed(1)}s live concert clip (stage context: ${slot.artist} — ${slot.track_title}).`,
      `1. Locate the single highest-energy drop/chorus window [peak_start_sec, peak_end_sec] between 10s and 25s (clamped to clip length ${probe.durationSec.toFixed(1)}s).`,
      `2. Score viral_score (0-100), brand_safe (boolean), and crowd_sentiment ("euphoric" | "high_energy" | "chill").`,
      `3. Brand screen-time audit: list every brand logo or brand name that is actually legible on screen at any moment (stage banners, LED walls, screens, signage, cups/merch). For each brand give EVERY time interval [start_sec, end_sec] on the clip timeline (0 to ${probe.durationSec.toFixed(1)}s) during which it is visible, and a confidence (0-1) that the brand is really there. Only report what you can see in the frames — do not infer sponsors from the event, the artist or the audio, and return an empty array if no brand is legible. Spell known festival partners exactly as: ${FESTIVAL_SPONSORS.join(", ")}.`,
      `4. Write 3 to 5 punchy uppercase kinetic_captions transcribed from the real sung lyrics or live stage energy, synced to seconds relative to peak_start_sec (starting at 0.4s), each with a single highlight_word.`,
      `5. If you can clearly identify the real artist and song title from the clip's audio vocals, melody, or stage screens, provide detected_artist and detected_track_title; otherwise return empty strings.`,
    ].join("\n");

    // Short clips are sampled at 2 fps (default 1) so brand intervals are timed to ~0.5s.
    const videoPart = createPartFromUri(currentFile.uri, currentFile.mimeType || "video/mp4");
    if (probe.durationSec > 0 && probe.durationSec <= 90) {
      videoPart.videoMetadata = { fps: 2 };
    }
    const contents = createUserContent([videoPart, prompt]);

    const invokeModel = async (modelName: string) =>
      ai.models.generateContent({
        model: modelName,
        contents,
        config: {
          responseMimeType: "application/json",
          responseJsonSchema: GEMINI_RESPONSE_SCHEMA,
        },
      });

    let response;
    try {
      response = await invokeModel(primaryModel);
    } catch (err) {
      if (isTransientUnavailableError(err)) {
        await sleep(1500);
        response = await invokeModel(primaryModel);
      } else if (primaryModel !== "gemini-2.5-flash" && isModelNotFoundError(err)) {
        response = await invokeModel("gemini-2.5-flash");
      } else {
        throw err;
      }
    }

    const rawText = response.text?.trim();
    if (!rawText) return null;
    const parsed = JSON.parse(rawText) as {
      peak_start_sec: number;
      peak_end_sec: number;
      viral_score: number;
      brand_safe: boolean;
      crowd_sentiment: CrowdSentiment;
      detected_sponsors: RawSponsorReport[];
      kinetic_captions: KineticCaption[];
      detected_artist?: string;
      detected_track_title?: string;
    };

    const window = clampPeakWindow(
      parsed.peak_start_sec ?? 1.0,
      parsed.peak_end_sec ?? probe.durationSec,
      probe.durationSec
    );

    // Screen time = union of the reported intervals (duplicates merged, names canonical).
    const { sponsors, appearances } = buildSponsorDetections(
      parsed.detected_sponsors,
      probe.durationSec
    );

    const rawCaptions =
      parsed.kinetic_captions && parsed.kinetic_captions.length >= 2
        ? parsed.kinetic_captions.slice(0, 5)
        : null;

    // Normalize if Gemini emitted absolute clip timestamps instead of offsets relative to peak_start_sec
    const minCaptionStart = rawCaptions
      ? Math.min(...rawCaptions.map((c) => c.start_sec ?? 0))
      : 0;
    const captionShift =
      rawCaptions && window.start > 0.5 && minCaptionStart >= window.start - 0.2
        ? window.start
        : 0;

    const captions: KineticCaption[] = rawCaptions
      ? rawCaptions.map((c) => {
          const start = Math.max(0.2, (c.start_sec ?? 0) - captionShift);
          const end = Math.max(start + 1.2, (c.end_sec ?? start + 2.2) - captionShift);
          return {
            start_sec: Number(start.toFixed(2)),
            end_sec: Number(end.toFixed(2)),
            text: c.text.toUpperCase().slice(0, 64),
            highlight_word: (c.highlight_word || "").toUpperCase(),
          };
        })
      : slot.chorus_lyrics;

    const detectedArtist = parsed.detected_artist?.trim() || undefined;
    const detectedTrack = parsed.detected_track_title?.trim() || undefined;
    // The model must obey the enum, but an off-schema string would otherwise
    // throw in ClipJobSchema.parse and discard the whole analysis.
    const sentiment: CrowdSentiment = ["euphoric", "high_energy", "chill"].includes(
      parsed.crowd_sentiment ?? ""
    )
      ? parsed.crowd_sentiment
      : "euphoric";

    return {
      peak_start_sec: window.start,
      peak_end_sec: window.end,
      viral_score: Math.round(Math.max(0, Math.min(100, parsed.viral_score ?? 88))),
      brand_safe: Boolean(parsed.brand_safe ?? true),
      crowd_sentiment: sentiment,
      // What Gemini measured is the answer — also when it saw no brand at all. (Previously an
      // empty result on seeded clips was replaced by the timetable's hard-coded sponsors.)
      detected_sponsors: sponsors,
      sponsor_appearances: appearances,
      sponsor_source: "gemini_detected",
      kinetic_captions: captions,
      detected_artist:
        detectedArtist && !/^(unknown|none|n\/a)$/i.test(detectedArtist)
          ? detectedArtist
          : undefined,
      detected_track_title:
        detectedTrack && !/^(unknown|none|n\/a)$/i.test(detectedTrack)
          ? detectedTrack
          : undefined,
      duration_sec: probe.durationSec,
      adapter: "gemini_live",
    };
  } catch {
    return null;
  } finally {
    if (uploadedName) {
      void ai.files.delete({ name: uploadedName }).catch(() => {});
    }
  }
}

async function detectAudioEnergyPeakWindow(
  rawVideoPath: string,
  durationSec: number,
  hasAudio = true
): Promise<{ start: number; end: number; peakDb: number }> {
  if (!hasAudio) {
    const w = clampPeakWindow(0, Math.min(durationSec, 12), durationSec);
    return { ...w, peakDb: -12 };
  }
  try {
    const { stderr } = await runFfmpegCommand(
      [
        "-i",
        rawVideoPath,
        "-af",
        "astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level",
        "-f",
        "null",
        "-",
      ],
      12_000
    );

    const rmsValues = Array.from(
      stderr.matchAll(/lavfi\.astats\.Overall\.RMS_level=(-?\d+(?:\.\d+)?)/g)
    ).map((m) => Number(m[1]));

    if (rmsValues.length === 0) {
      const w = clampPeakWindow(1.2, Math.min(durationSec, 13.2), durationSec);
      return { ...w, peakDb: -12 };
    }

    let bestFrameIdx = 0;
    let peakDb = -100;
    for (let i = 0; i < rmsValues.length; i++) {
      if (Number.isFinite(rmsValues[i]) && rmsValues[i] > peakDb) {
        peakDb = rmsValues[i];
        bestFrameIdx = i;
      }
    }

    const peakTimeSec = (bestFrameIdx / rmsValues.length) * durationSec;
    const targetLen = Math.min(14, Math.max(10, durationSec - 1.5));
    const startGuess = Math.max(0, peakTimeSec - targetLen * 0.35);
    const w = clampPeakWindow(startGuess, startGuess + targetLen, durationSec);
    return { ...w, peakDb };
  } catch {
    const w = clampPeakWindow(1.5, Math.min(durationSec, 13.5), durationSec);
    return { ...w, peakDb: -12 };
  }
}

export async function runVideoAnalysis(params: {
  rawVideoPath: string;
  stageQr: string;
  sampleSlotId?: string;
  isUserUpload?: boolean;
}): Promise<VideoAnalysisResult> {
  const { rawVideoPath, stageQr, sampleSlotId, isUserUpload = false } = params;
  const slot =
    (sampleSlotId ? getSlotById(sampleSlotId) : undefined) ??
    getSlotByStageQr(stageQr);

  // Deterministic file hash cache when GEMINI_API_KEY is absent.
  // Key on content identity (size + mtime), NOT the path: rawVideoPath embeds the
  // unique job_id, so a path-based key never repeats across submissions (cache
  // never hits for user uploads) and leaks entries for the process lifetime.
  const stat = fs.statSync(rawVideoPath);
  const cacheKey = crypto
    .createHash("sha256")
    .update(
      `${stat.size}:${stat.mtimeMs}:${stageQr}:${slot.id}:${isUserUpload}:${Boolean(process.env.GEMINI_API_KEY)}`
    )
    .digest("hex");

  const cached = analysisCache.get(cacheKey);
  if (cached) {
    // Refresh recency for LRU purposes.
    analysisCacheSet(cacheKey, cached);
    return cached;
  }

  const probe = await probeVideoFile(rawVideoPath);

  // 1. Live Gemini 3.8 Flash multimodal video analysis
  const geminiResult = await tryGeminiAnalysis(
    rawVideoPath,
    probe,
    slot,
    isUserUpload
  );
  if (geminiResult) {
    analysisCacheSet(cacheKey, geminiResult);
    return geminiResult;
  }

  // 2. Deterministic FFprobe + FFmpeg astats energy peak fallback
  const energy = await detectAudioEnergyPeakWindow(
    rawVideoPath,
    probe.durationSec,
    probe.hasAudio
  );

  // Derive realistic viral score (82–96) from peak acoustic energy
  const energyBoost = Math.round(
    Math.max(0, Math.min(14, (energy.peakDb + 26) * 0.8))
  );
  const viralScore = Math.min(97, Math.max(82, 83 + energyBoost));

  const result: VideoAnalysisResult = {
    peak_start_sec: energy.start,
    peak_end_sec: energy.end,
    viral_score: viralScore,
    brand_safe: true,
    crowd_sentiment: viralScore >= 90 ? "euphoric" : "high_energy",
    // No vision model: nothing was measured. A fan upload gets no sponsors (instead of the
    // timetable's made-up numbers); the seeded demo clips keep the timetable figures,
    // explicitly labelled as an estimate in the War Room.
    detected_sponsors: isUserUpload ? [] : slot.stage_sponsors.map((sp) => ({ ...sp })),
    sponsor_appearances: [],
    sponsor_source: isUserUpload ? "not_analyzed" : "timetable_estimate",
    kinetic_captions: slot.chorus_lyrics.map((c) => ({ ...c })),
    duration_sec: probe.durationSec,
    adapter: "ffprobe_astats_fallback",
  };

  analysisCacheSet(cacheKey, result);
  return result;
}
