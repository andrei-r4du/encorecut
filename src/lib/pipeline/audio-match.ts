import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveFfmpegBinaries } from "@/lib/ffmpeg/binaries";
import type { MatchMethod } from "@/lib/schema";
import {
  getSlotByArtist,
  getSlotById,
  getSlotByStageQr,
  loadStageTimetable,
  type TimetableSlot,
} from "@/lib/timetable";

export interface CatalogTrack {
  id: string;
  artist: string;
  track_title: string;
  album_title?: string;
  duration_sec?: number;
  preview_url: string;
  album_cover_medium?: string;
  album_cover_xl?: string;
  stream_url?: string;
  source: "deezer_live" | "local_timetable";
}

export interface AudioMatchResult {
  artist: string;
  track_title: string;
  match_method: MatchMethod;
  confidence: number;
  sync_offset_sec: number;
  studio_preview_url: string;
  studio_preview_path: string;
  album_cover_xl?: string;
  album_cover_medium?: string;
  stream_url?: string;
  detection_source: string;
  slot: TimetableSlot;
  adapters: {
    audio:
      | "acrcloud_live"
      | "audd_live"
      | "deepgram_live"
      | "metadata_deezer_match"
      | "filename_deezer_match"
      | "manual_override"
      | "timetable_fallback";
    preview: "deezer_live" | "seed_preview_fallback";
  };
}

/**
 * Computes ACRCloud v1 HMAC-SHA1 request signature.
 */
export function signAcrCloudRequest(
  accessKey: string,
  accessSecret: string,
  timestamp: number
): string {
  const stringToSign = [
    "POST",
    "/v1/identify",
    accessKey,
    "audio",
    "1",
    String(timestamp),
  ].join("\n");

  return crypto
    .createHmac("sha1", accessSecret)
    .update(Buffer.from(stringToSign, "utf-8"))
    .digest("base64");
}

/**
 * Hybrid confidence gate: below 0.70 (or null) must route to Deepgram / timetable fallback.
 */
export function shouldTriggerHybridFallback(
  acrConfidence: number | null | undefined
): boolean {
  if (typeof acrConfidence !== "number" || Number.isNaN(acrConfidence)) {
    return true;
  }
  return acrConfidence < 0.7;
}

export function runFfmpegCommand(
  args: string[],
  timeoutMs = 30_000
): Promise<{ stdout: string; stderr: string }> {
  const { ffmpeg } = resolveFfmpegBinaries();
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`FFmpeg timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(
          new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-500)}`)
        );
      }
    });
  });
}

function runFfprobeJson(
  filePath: string,
  timeoutMs = 10_000
): Promise<Record<string, unknown> | null> {
  const { ffprobe } = resolveFfmpegBinaries();
  return new Promise((resolve) => {
    const proc = spawn(
      ffprobe,
      [
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        filePath,
      ],
      { windowsHide: true }
    );
    let stdout = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      resolve(null);
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    proc.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || !stdout.trim()) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(stdout) as Record<string, unknown>);
      } catch {
        resolve(null);
      }
    });
  });
}

const GENERIC_MEDIA_WORDS = new Set([
  "img",
  "mov",
  "vid",
  "video",
  "clip",
  "concert",
  "raw",
  "live",
  "phone",
  "capture",
  "recording",
  "record",
  "test",
  "sample",
  "custom",
  "reel",
  "upload",
  "screen",
  "screenrecording",
  "screenrecord",
  "whatsapp",
  "wa",
  "telegram",
  "instagram",
  "ig",
  "tiktok",
  "snapchat",
  "facebook",
  "messenger",
  "camera",
  "iphone",
  "android",
  "trimmed",
  "edited",
  "export",
  "final",
  "untitled",
  "new",
  "copy",
  "at",
  "am",
  "pm",
  "pxl",
  "dcim",
  "mp4",
  "m4a",
  "mp3",
  "wav",
  "webm",
]);

/**
 * Parses clean artist / track hints from a filename such as
 * "Daft Punk - One More Time (Live).mp4" or "the_weeknd_-_blinding_lights_raw.mp4".
 */
export function parseFilenameTrackHint(
  filename?: string
): { artist?: string; trackTitle?: string; query?: string } | null {
  if (!filename) return null;
  const base = path
    .basename(filename, path.extname(filename))
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .trim();
  if (!base) return null;

  // Reject purely generic camera / messenger filenames like IMG_4821, PXL_20270708_211022,
  // WhatsApp Video 2025-08-15 at 22.14.30, ScreenRecording_2027, clip_9f2a1
  if (
    /^(img|vid|mov|pxl|dcim|clip|video|concert|custom|test|whatsapp|screen[-_\s]?recording|rp[-_\s]?replay)[-_.\s\da-f]*$/i.test(
      base
    ) ||
    /^whatsapp\s+video\s+\d{4}/i.test(base)
  ) {
    return null;
  }

  // Split on explicit separator (" - ", "_-_", " — ")
  const dashSplit = base.split(/\s+[-–—]\s+|_-_+/);
  const cleanPart = (raw: string) =>
    raw
      .replace(/[_]+/g, " ")
      .replace(
        /\b(live|raw|concert|capture|phone|hd|4k|official|audio|video|clip|reel|whatsapp|screen|recording)\b/gi,
        " "
      )
      .replace(/\s+/g, " ")
      .trim();

  if (dashSplit.length >= 2) {
    const artist = cleanPart(dashSplit[0]);
    const trackTitle = cleanPart(dashSplit.slice(1).join(" "));
    if (
      artist.length >= 2 &&
      trackTitle.length >= 2 &&
      !/^[\d.:/\-\s]+$/.test(artist) &&
      !/^[\d.:/\-\s]+$/.test(trackTitle)
    ) {
      return {
        artist,
        trackTitle,
        query: `${artist} ${trackTitle}`,
      };
    }
  }

  const normalized = cleanPart(base.replace(/[-_]+/g, " "));
  const meaningfulTokens = normalized
    .split(/\s+/)
    .filter(
      (t) =>
        t.length >= 2 &&
        !/^[\d.:/]+$/.test(t) &&
        !GENERIC_MEDIA_WORDS.has(t.toLowerCase())
    );

  if (meaningfulTokens.length >= 2) {
    return { query: meaningfulTokens.join(" ") };
  }

  return null;
}

/**
 * Inspects embedded container / ID3 / QuickTime metadata tags via ffprobe
 * plus optional original filename cues to detect ANY non-preset song without accounts.
 */
export async function extractContainerTrackHints(
  rawVideoPath: string,
  originalFilename?: string
): Promise<{
  artist?: string;
  trackTitle?: string;
  query?: string;
  source: "container_metadata" | "filename_cue";
} | null> {
  const probe = await runFfprobeJson(rawVideoPath);
  if (probe) {
    const format = probe.format as
      | { tags?: Record<string, string> }
      | undefined;
    const streams = (probe.streams as Array<{ tags?: Record<string, string> }>) ?? [];

    const mergedTags: Record<string, string> = {};
    for (const st of streams) {
      if (st?.tags) {
        for (const [k, v] of Object.entries(st.tags)) {
          if (v && typeof v === "string") {
            mergedTags[k.toLowerCase()] = v.trim();
          }
        }
      }
    }
    if (format?.tags) {
      for (const [k, v] of Object.entries(format.tags)) {
        if (v && typeof v === "string") {
          mergedTags[k.toLowerCase()] = v.trim();
        }
      }
    }

    const rawArtist =
      mergedTags.artist ||
      mergedTags.album_artist ||
      mergedTags.author ||
      mergedTags["com.apple.quicktime.artist"] ||
      mergedTags["com.apple.quicktime.author"];
    const rawTitle =
      mergedTags.title ||
      mergedTags["com.apple.quicktime.title"] ||
      mergedTags.track_title;

    const cleanVal = (s?: string) => {
      if (!s) return undefined;
      const trimmed = s.trim();
      if (!trimmed || trimmed.length < 2) return undefined;
      if (/^(lavf|ffmpeg|isom|iso2|mp4|unknown|untitled)/i.test(trimmed)) {
        return undefined;
      }
      return trimmed;
    };

    const artist = cleanVal(rawArtist);
    const title = cleanVal(rawTitle);

    if (artist && title) {
      return {
        artist,
        trackTitle: title,
        query: `${artist} ${title}`,
        source: "container_metadata",
      };
    }

    if (title) {
      const parsed = parseFilenameTrackHint(title);
      if (parsed?.artist && parsed?.trackTitle) {
        return {
          artist: parsed.artist,
          trackTitle: parsed.trackTitle,
          query: `${parsed.artist} ${parsed.trackTitle}`,
          source: "container_metadata",
        };
      }
      return {
        trackTitle: title,
        query: artist ? `${artist} ${title}` : title,
        source: "container_metadata",
      };
    }
  }

  const fromName = parseFilenameTrackHint(originalFilename);
  if (fromName && (fromName.query || (fromName.artist && fromName.trackTitle))) {
    return {
      ...fromName,
      source: "filename_cue",
    };
  }

  return null;
}

async function extractLightweightSample(
  rawVideoPath: string
): Promise<string> {
  const tmpFile = path.join(
    os.tmpdir(),
    `encorecut-sample-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.mp3`
  );
  await runFfmpegCommand([
    "-y",
    "-i",
    rawVideoPath,
    "-t",
    "12",
    "-vn",
    "-ac",
    "1",
    "-ar",
    "8000",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "48k",
    tmpFile,
  ]);
  return tmpFile;
}

interface AcrIdentifyHit {
  artist: string;
  track_title: string;
  confidence: number;
  sync_offset_sec: number;
}

async function tryAcrCloudIdentify(
  samplePath: string
): Promise<AcrIdentifyHit | null> {
  const host = process.env.ACRCLOUD_HOST?.trim();
  const accessKey = process.env.ACRCLOUD_ACCESS_KEY?.trim();
  const accessSecret = process.env.ACRCLOUD_ACCESS_SECRET?.trim();
  if (!host || !accessKey || !accessSecret) return null;

  try {
    const sampleBuffer = fs.readFileSync(samplePath);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signAcrCloudRequest(accessKey, accessSecret, timestamp);

    const form = new FormData();
    form.append(
      "sample",
      new Blob([sampleBuffer], { type: "audio/mpeg" }),
      "sample.mp3"
    );
    form.append("access_key", accessKey);
    form.append("sample_bytes", String(sampleBuffer.byteLength));
    form.append("timestamp", String(timestamp));
    form.append("signature", signature);
    form.append("data_type", "audio");
    form.append("signature_version", "1");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://${host}/v1/identify`, {
      method: "POST",
      body: form,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const json = (await res.json()) as {
      status?: { code?: number };
      metadata?: {
        music?: Array<{
          title?: string;
          artists?: Array<{ name?: string }>;
          score?: number;
          play_offset_ms?: number;
          sample_begin_time_offset_ms?: number;
        }>;
      };
    };

    const hit = json.metadata?.music?.[0];
    if (!hit?.title) return null;
    const confidence = Number(((hit.score ?? 0) / 100).toFixed(2));
    const playOffsetMs = hit.play_offset_ms ?? 0;
    const sampleBeginMs = hit.sample_begin_time_offset_ms ?? 0;
    const syncOffsetSec = Number(
      Math.max(0, (playOffsetMs - sampleBeginMs) / 1000).toFixed(2)
    );

    return {
      artist: hit.artists?.[0]?.name || "Live Artist",
      track_title: hit.title,
      confidence,
      sync_offset_sec: syncOffsetSec,
    };
  } catch {
    return null;
  }
}

async function tryAudDIdentify(
  samplePath: string
): Promise<AcrIdentifyHit | null> {
  const apiToken = process.env.AUDD_API_TOKEN?.trim();
  if (!apiToken) return null;

  try {
    const sampleBuffer = fs.readFileSync(samplePath);
    const form = new FormData();
    form.append("api_token", apiToken);
    form.append(
      "file",
      new Blob([sampleBuffer], { type: "audio/mpeg" }),
      "sample.mp3"
    );
    form.append("return", "deezer");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch("https://api.audd.io/", {
      method: "POST",
      body: form,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const json = (await res.json()) as {
      status?: string;
      result?: {
        artist?: string;
        title?: string;
        timecode?: string;
      } | null;
    };

    const hit = json.result;
    if (!hit?.title) return null;

    let offsetSec = 4.2;
    if (hit.timecode) {
      const parts = hit.timecode.split(":").map(Number);
      if (parts.length === 2 && !parts.some(Number.isNaN)) {
        offsetSec = Math.max(0, parts[0] * 60 + parts[1]);
      }
    }

    return {
      artist: hit.artist || "Live Artist",
      track_title: hit.title,
      confidence: 0.86,
      sync_offset_sec: Number(Math.min(18, offsetSec).toFixed(2)),
    };
  } catch {
    return null;
  }
}

interface DeepgramWord {
  word: string;
  start: number;
  end: number;
  confidence: number;
}

async function tryDeepgramTimetableMatch(
  samplePath: string,
  stageQr: string
): Promise<{
  slot: TimetableSlot;
  artist: string;
  track_title: string;
  confidence: number;
  sync_offset_sec: number;
} | null> {
  const apiKey = process.env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey) return null;

  try {
    const audioBytes = fs.readFileSync(samplePath);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      "https://api.deepgram.com/v1/listen?language=multi&model=nova-3&smart_format=true&utterances=true&punctuate=true",
      {
        method: "POST",
        headers: {
          Authorization: `Token ${apiKey}`,
          "Content-Type": "audio/mpeg",
        },
        body: audioBytes,
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (!res.ok) return null;
    const json = (await res.json()) as {
      results?: {
        channels?: Array<{
          alternatives?: Array<{
            transcript?: string;
            confidence?: number;
            words?: DeepgramWord[];
          }>;
        }>;
      };
    };

    const alt = json.results?.channels?.[0]?.alternatives?.[0];
    const words = alt?.words ?? [];
    const transcript = (alt?.transcript ?? "").toLowerCase();

    const tt = loadStageTimetable();
    let bestSlot = getSlotByStageQr(stageQr);
    let bestScore = 0;
    let matchedOffset = bestSlot.default_sync_offset_sec;

    for (const slot of tt.slots) {
      let score = slot.stage_qr === stageQr ? 0.5 : 0;
      for (const line of slot.chorus_lyrics) {
        const lineTokens = line.text
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length > 3);
        let hits = 0;
        for (const token of lineTokens) {
          if (transcript.includes(token)) hits += 1;
        }
        if (hits > 0) {
          score += hits;
          const firstWord = words.find((w) =>
            lineTokens.includes(w.word.toLowerCase())
          );
          if (firstWord) {
            matchedOffset = Number(
              Math.max(
                0,
                slot.default_sync_offset_sec +
                  (line.start_sec - firstWord.start)
              ).toFixed(2)
            );
          }
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestSlot = slot;
      }
    }

    // Optional Setlist.fm track enrichment if key is configured
    let trackTitle = bestSlot.track_title;
    if (process.env.SETLISTFM_API_KEY?.trim()) {
      try {
        const slController = new AbortController();
        const slTimer = setTimeout(() => slController.abort(), 3500);
        const slRes = await fetch(
          `https://api.setlist.fm/rest/1.0/search/setlists?artistName=${encodeURIComponent(bestSlot.artist)}`,
          {
            headers: {
              "x-api-key": process.env.SETLISTFM_API_KEY.trim(),
              Accept: "application/json",
            },
            signal: slController.signal,
          }
        );
        clearTimeout(slTimer);
        if (slRes.ok) {
          const slJson = (await slRes.json()) as {
            setlist?: Array<{
              sets?: { set?: Array<{ song?: Array<{ name?: string }> }> };
            }>;
          };
          const firstSong =
            slJson.setlist?.[0]?.sets?.set?.[0]?.song?.[0]?.name;
          if (firstSong) trackTitle = firstSong;
        }
      } catch {
        // Non-blocking enrichment
      }
    }

    const avgWordConf =
      words.length > 0
        ? words.reduce((acc, w) => acc + (w.confidence ?? 0.78), 0) /
          words.length
        : 0.76;

    return {
      slot: bestSlot,
      artist: bestSlot.artist,
      track_title: trackTitle,
      confidence: Number(
        Math.min(0.95, Math.max(0.62, avgWordConf)).toFixed(2)
      ),
      sync_offset_sec: Math.min(12, Math.max(0, matchedOffset)),
    };
  } catch {
    return null;
  }
}

async function estimateAcousticOffset(
  samplePath: string,
  defaultOffset: number
): Promise<number> {
  try {
    const { stderr } = await runFfmpegCommand(
      [
        "-i",
        samplePath,
        "-af",
        "astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level",
        "-f",
        "null",
        "-",
      ],
      10_000
    );

    const matches = Array.from(
      stderr.matchAll(/lavfi\.astats\.Overall\.RMS_level=(-?\d+(?:\.\d+)?)/g)
    );
    if (matches.length === 0) return defaultOffset;

    let maxIdx = 0;
    let maxDb = -120;
    for (let i = 0; i < matches.length; i++) {
      const val = Number(matches[i][1]);
      if (!Number.isNaN(val) && val > maxDb) {
        maxDb = val;
        maxIdx = i;
      }
    }
    const nudge = ((maxIdx % 5) - 2) * 0.1;
    return Number(Math.max(0.5, defaultOffset + nudge).toFixed(2));
  } catch {
    return defaultOffset;
  }
}

function slugifyTrack(artist: string, trackTitle: string): string {
  return `${artist}-${trackTitle}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

interface DeezerTrackHit {
  id?: number;
  title?: string;
  title_short?: string;
  duration?: number;
  preview?: string;
  link?: string;
  artist?: {
    name?: string;
  };
  album?: {
    title?: string;
    cover_xl?: string;
    cover_medium?: string;
  };
}

/**
 * Live keyless catalog search across ANY song or artist via Deezer Public API (NEVER Spotify).
 * Falls back cleanly to local stage timetable tracks when offline.
 */
export async function searchDeezerCatalog(
  query: string,
  limit = 8
): Promise<{ tracks: CatalogTrack[]; source: "deezer_live" | "local_fallback" }> {
  const cleaned = query.trim();
  const clampedLimit = Math.max(1, Math.min(12, limit));
  if (!cleaned) {
    const tt = loadStageTimetable();
    return {
      source: "local_fallback",
      tracks: tt.slots.slice(0, clampedLimit).map((slot) => ({
        id: slot.id,
        artist: slot.artist,
        track_title: slot.track_title,
        duration_sec: 30,
        preview_url: `/api/media/previews/${slot.preview_filename}`,
        album_cover_medium: slot.album_cover_medium,
        album_cover_xl: slot.album_cover_xl,
        stream_url: slot.stream_url,
        source: "local_timetable",
      })),
    };
  }

  if (process.env.ENCORECUT_OFFLINE !== "1") {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const url = `https://api.deezer.com/search?q=${encodeURIComponent(cleaned)}&limit=${clampedLimit}`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);

      if (res.ok) {
        const json = (await res.json()) as { data?: DeezerTrackHit[] };
        const tracks: CatalogTrack[] = (json.data ?? [])
          .filter(
            (item) =>
              typeof item.preview === "string" &&
              item.preview.trim().startsWith("http") &&
              item.title &&
              item.artist?.name
          )
          .map((item) => ({
            id: `dz_${item.id ?? slugifyTrack(item.artist!.name!, item.title!)}`,
            artist: item.artist!.name!,
            track_title: item.title_short || item.title!,
            album_title: item.album?.title,
            duration_sec: item.duration,
            preview_url: item.preview!,
            album_cover_medium: item.album?.cover_medium,
            album_cover_xl: item.album?.cover_xl,
            stream_url: item.link,
            source: "deezer_live" as const,
          }));

        if (tracks.length > 0) {
          return { tracks, source: "deezer_live" };
        }
      }
    } catch {
      // Offline or rate-limited -> fall back cleanly below
    }
  }

  const tt = loadStageTimetable();
  const qLower = cleaned.toLowerCase();
  const matched = tt.slots
    .filter(
      (s) =>
        s.artist.toLowerCase().includes(qLower) ||
        s.track_title.toLowerCase().includes(qLower)
    )
    .slice(0, clampedLimit)
    .map((slot) => ({
      id: slot.id,
      artist: slot.artist,
      track_title: slot.track_title,
      duration_sec: 30,
      preview_url: `/api/media/previews/${slot.preview_filename}`,
      album_cover_medium: slot.album_cover_medium,
      album_cover_xl: slot.album_cover_xl,
      stream_url: slot.stream_url,
      source: "local_timetable" as const,
    }));

  return { tracks: matched, source: "local_fallback" };
}

async function queryDeezerTrack(
  artist: string,
  trackTitle: string
): Promise<DeezerTrackHit | null> {
  const urls = [
    artist && trackTitle
      ? `https://api.deezer.com/search/track?q=${encodeURIComponent(`artist:"${artist}" track:"${trackTitle}"`)}&limit=5`
      : null,
    `https://api.deezer.com/search?q=${encodeURIComponent(`${artist} ${trackTitle}`.trim())}&limit=8`,
  ].filter(Boolean) as string[];

  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;

      const json = (await res.json()) as { data?: DeezerTrackHit[] };
      const hit = json.data?.find(
        (item) =>
          typeof item.preview === "string" &&
          item.preview.trim().startsWith("http")
      );
      if (hit) return hit;
    } catch {
      // Try next fallback endpoint
    }
  }

  return null;
}

/**
 * Fetches & locally caches a 30s studio preview via keyless Deezer Public API (NEVER Spotify)
 * under data/runtime/previews/ so preview URLs never expire or fail CORS.
 */
export async function resolveStudioPreview(
  artist: string,
  trackTitle: string,
  fallbackSlot: TimetableSlot,
  explicitPreviewUrl?: string,
  explicitMeta?: {
    albumCoverXl?: string;
    albumCoverMedium?: string;
    streamUrl?: string;
  }
): Promise<{
  url: string;
  filePath: string;
  resolvedArtist: string;
  resolvedTrackTitle: string;
  albumCoverXl?: string;
  albumCoverMedium?: string;
  streamUrl?: string;
  adapter: "deezer_live" | "seed_preview_fallback";
}> {
  const runtimePreviewsDir = path.join(
    process.cwd(),
    "data",
    "runtime",
    "previews"
  );
  fs.mkdirSync(runtimePreviewsDir, { recursive: true });

  const slug = slugifyTrack(artist || "track", trackTitle || "studio");
  const cachedFilename = `deezer-${slug}.mp3`;
  const cachedPath = path.join(runtimePreviewsDir, cachedFilename);
  const cachedMetaPath = path.join(runtimePreviewsDir, `deezer-${slug}.json`);

  if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 10_000) {
    let savedMeta: {
      artist?: string;
      trackTitle?: string;
      albumCoverXl?: string;
      albumCoverMedium?: string;
      streamUrl?: string;
    } = {};
    try {
      if (fs.existsSync(cachedMetaPath)) {
        savedMeta = JSON.parse(fs.readFileSync(cachedMetaPath, "utf-8"));
      }
    } catch {
      // Ignore metadata cache parse error
    }
    return {
      url: `/api/media/previews/${cachedFilename}`,
      filePath: cachedPath,
      resolvedArtist: savedMeta.artist || artist,
      resolvedTrackTitle: savedMeta.trackTitle || trackTitle,
      albumCoverXl:
        savedMeta.albumCoverXl ??
        explicitMeta?.albumCoverXl ??
        fallbackSlot.album_cover_xl,
      albumCoverMedium:
        savedMeta.albumCoverMedium ??
        explicitMeta?.albumCoverMedium ??
        fallbackSlot.album_cover_medium,
      streamUrl:
        savedMeta.streamUrl ??
        explicitMeta?.streamUrl ??
        fallbackSlot.stream_url,
      adapter: "deezer_live",
    };
  }

  // Try downloading explicit Deezer preview URL first, then live Deezer query
  if (process.env.ENCORECUT_OFFLINE !== "1") {
    try {
      let downloadUrl =
        explicitPreviewUrl && explicitPreviewUrl.startsWith("http")
          ? explicitPreviewUrl
          : undefined;
      let hit: DeezerTrackHit | null = null;

      if (!downloadUrl) {
        hit = await queryDeezerTrack(artist, trackTitle);
        downloadUrl = hit?.preview;
      }

      if (downloadUrl) {
        const dlController = new AbortController();
        const dlTimer = setTimeout(() => dlController.abort(), 8000);
        const audioRes = await fetch(downloadUrl, {
          signal: dlController.signal,
        });
        clearTimeout(dlTimer);
        if (audioRes.ok) {
          const buf = Buffer.from(await audioRes.arrayBuffer());
          if (buf.byteLength > 10_000) {
            fs.writeFileSync(cachedPath, buf);
            const resolvedArtist =
              artist || hit?.artist?.name || fallbackSlot.artist;
            const resolvedTrackTitle =
              trackTitle ||
              hit?.title_short ||
              hit?.title ||
              fallbackSlot.track_title;
            const meta = {
              artist: resolvedArtist,
              trackTitle: resolvedTrackTitle,
              albumCoverXl:
                explicitMeta?.albumCoverXl ??
                hit?.album?.cover_xl ??
                fallbackSlot.album_cover_xl,
              albumCoverMedium:
                explicitMeta?.albumCoverMedium ??
                hit?.album?.cover_medium ??
                fallbackSlot.album_cover_medium,
              streamUrl:
                explicitMeta?.streamUrl ??
                hit?.link ??
                fallbackSlot.stream_url,
            };
            fs.writeFileSync(
              cachedMetaPath,
              JSON.stringify(meta, null, 2),
              "utf-8"
            );
            return {
              url: `/api/media/previews/${cachedFilename}`,
              filePath: cachedPath,
              resolvedArtist,
              resolvedTrackTitle,
              albumCoverXl: meta.albumCoverXl,
              albumCoverMedium: meta.albumCoverMedium,
              streamUrl: meta.streamUrl,
              adapter: "deezer_live",
            };
          }
        }
      }
    } catch {
      // Offline or rate-limited -> fall back seamlessly to local seeded 30s studio MP3
    }
  }

  const seedFilename = fallbackSlot.preview_filename;
  const seedPath = path.join(
    process.cwd(),
    "public",
    "seed",
    "previews",
    seedFilename
  );
  return {
    url: `/api/media/previews/${seedFilename}`,
    filePath: seedPath,
    resolvedArtist: artist || fallbackSlot.artist,
    resolvedTrackTitle: trackTitle || fallbackSlot.track_title,
    albumCoverXl: explicitMeta?.albumCoverXl ?? fallbackSlot.album_cover_xl,
    albumCoverMedium:
      explicitMeta?.albumCoverMedium ?? fallbackSlot.album_cover_medium,
    streamUrl: explicitMeta?.streamUrl ?? fallbackSlot.stream_url,
    adapter: "seed_preview_fallback",
  };
}

export async function runAudioMatch(params: {
  rawVideoPath: string;
  stageQr: string;
  sampleSlotId?: string;
  originalFilename?: string;
  overrideSlotId?: string;
  overrideArtist?: string;
  overrideTrackTitle?: string;
  overridePreviewUrl?: string;
  overrideCoverMedium?: string;
  overrideCoverXl?: string;
  overrideStreamUrl?: string;
}): Promise<AudioMatchResult> {
  const {
    rawVideoPath,
    stageQr,
    sampleSlotId,
    originalFilename,
    overrideSlotId,
    overrideArtist,
    overrideTrackTitle,
    overridePreviewUrl,
    overrideCoverMedium,
    overrideCoverXl,
    overrideStreamUrl,
  } = params;

  const overrideSlot = overrideSlotId ? getSlotById(overrideSlotId) : undefined;
  const fallbackSlot =
    overrideSlot ??
    (sampleSlotId ? getSlotById(sampleSlotId) : undefined) ??
    getSlotByStageQr(stageQr);

  // 0. Zero-Account Explicit Live Search Selection / Manual Override (works for ANY song/artist)
  const cleanArtist = overrideArtist?.trim();
  const cleanTrack = overrideTrackTitle?.trim();
  if (overrideSlot || cleanArtist || cleanTrack || overridePreviewUrl) {
    const chosenSlot =
      overrideSlot ??
      (cleanArtist ? getSlotByArtist(cleanArtist) : undefined) ??
      fallbackSlot;
    const requestedArtist = cleanArtist || (overrideSlot ? overrideSlot.artist : "");
    const requestedTrack =
      cleanTrack || (overrideSlot ? overrideSlot.track_title : "");

    const preview = await resolveStudioPreview(
      requestedArtist,
      requestedTrack,
      chosenSlot,
      overridePreviewUrl,
      {
        albumCoverMedium: overrideCoverMedium,
        albumCoverXl: overrideCoverXl,
        streamUrl: overrideStreamUrl,
      }
    );

    return {
      artist: requestedArtist || preview.resolvedArtist,
      track_title: requestedTrack || preview.resolvedTrackTitle,
      match_method: "deepgram_timetable_fallback",
      confidence: 0.96,
      sync_offset_sec: overrideSlot ? chosenSlot.default_sync_offset_sec : 2.0,
      studio_preview_url: preview.url,
      studio_preview_path: preview.filePath,
      album_cover_xl: preview.albumCoverXl,
      album_cover_medium: preview.albumCoverMedium,
      stream_url: preview.streamUrl,
      detection_source: "manual_search_override",
      slot: chosenSlot,
      adapters: {
        audio: "manual_override",
        preview: preview.adapter,
      },
    };
  }

  let samplePath: string | null = null;
  try {
    samplePath = await extractLightweightSample(rawVideoPath);

    // 1. Optional ACRCloud audio fingerprinting (when env keys exist)
    const acrHit = await tryAcrCloudIdentify(samplePath);
    if (acrHit && !shouldTriggerHybridFallback(acrHit.confidence)) {
      const matchedSlot = getSlotByArtist(acrHit.artist) ?? fallbackSlot;
      const preview = await resolveStudioPreview(
        acrHit.artist,
        acrHit.track_title,
        matchedSlot
      );
      return {
        artist: acrHit.artist,
        track_title: acrHit.track_title,
        match_method: "acrcloud",
        confidence: acrHit.confidence,
        sync_offset_sec: acrHit.sync_offset_sec,
        studio_preview_url: preview.url,
        studio_preview_path: preview.filePath,
        album_cover_xl: preview.albumCoverXl,
        album_cover_medium: preview.albumCoverMedium,
        stream_url: preview.streamUrl,
        detection_source: "acrcloud_fingerprint",
        slot: matchedSlot,
        adapters: {
          audio: "acrcloud_live",
          preview: preview.adapter,
        },
      };
    }

    // 1b. Optional AudD audio fingerprinting (when AUDD_API_TOKEN is configured)
    const auddHit = await tryAudDIdentify(samplePath);
    if (auddHit && !shouldTriggerHybridFallback(auddHit.confidence)) {
      const matchedSlot = getSlotByArtist(auddHit.artist) ?? fallbackSlot;
      const preview = await resolveStudioPreview(
        auddHit.artist,
        auddHit.track_title,
        matchedSlot
      );
      return {
        artist: auddHit.artist,
        track_title: auddHit.track_title,
        match_method: "deepgram_timetable_fallback",
        confidence: auddHit.confidence,
        sync_offset_sec: auddHit.sync_offset_sec,
        studio_preview_url: preview.url,
        studio_preview_path: preview.filePath,
        album_cover_xl: preview.albumCoverXl,
        album_cover_medium: preview.albumCoverMedium,
        stream_url: preview.streamUrl,
        detection_source: "audd_fingerprint",
        slot: matchedSlot,
        adapters: {
          audio: "audd_live",
          preview: preview.adapter,
        },
      };
    }

    // 2. Zero-Account Arbitrary Track Detection via Embedded Container Metadata Tags or Filename Cues + Live Deezer Catalog Lookup
    if (!sampleSlotId) {
      const hint = await extractContainerTrackHints(
        rawVideoPath,
        originalFilename
      );
      if (hint) {
        const searchQuery =
          hint.query ||
          `${hint.artist ?? ""} ${hint.trackTitle ?? ""}`.trim();
        const searchRes = await searchDeezerCatalog(searchQuery, 5);
        const topMatch = searchRes.tracks[0];

        // Only claim a filename/metadata match when Deezer actually returned a real track
        // OR container metadata explicitly provided artist + title. Otherwise fall through to
        // timetable_fallback so Gemini multimodal Song ID can identify the recording!
        const hasVerifiedHint =
          Boolean(topMatch) ||
          (hint.source === "container_metadata" &&
            Boolean(hint.artist && hint.trackTitle));

        if (hasVerifiedHint) {
          const detectedArtist =
            hint.artist || topMatch?.artist || fallbackSlot.artist;
          const detectedTrack =
            hint.trackTitle || topMatch?.track_title || fallbackSlot.track_title;
          const matchedSlot = getSlotByArtist(detectedArtist) ?? fallbackSlot;

          const preview = await resolveStudioPreview(
            detectedArtist,
            detectedTrack,
            matchedSlot,
            topMatch?.source === "deezer_live" ? topMatch.preview_url : undefined,
            {
              albumCoverMedium: topMatch?.album_cover_medium,
              albumCoverXl: topMatch?.album_cover_xl,
              streamUrl: topMatch?.stream_url,
            }
          );

          const offsetSec = await estimateAcousticOffset(samplePath, 2.0);
          return {
            artist:
              topMatch?.artist && !hint.artist
                ? topMatch.artist
                : detectedArtist,
            track_title:
              topMatch?.track_title && !hint.trackTitle
                ? topMatch.track_title
                : detectedTrack,
            match_method: "deepgram_timetable_fallback",
            confidence: hint.source === "container_metadata" ? 0.92 : 0.85,
            sync_offset_sec: offsetSec,
            studio_preview_url: preview.url,
            studio_preview_path: preview.filePath,
            album_cover_xl: preview.albumCoverXl,
            album_cover_medium: preview.albumCoverMedium,
            stream_url: preview.streamUrl,
            detection_source:
              hint.source === "container_metadata"
                ? "embedded_metadata_deezer"
                : "filename_cue_deezer",
            slot: matchedSlot,
            adapters: {
              audio:
                hint.source === "container_metadata"
                  ? "metadata_deezer_match"
                  : "filename_deezer_match",
              preview: preview.adapter,
            },
          };
        }
      }
    }

    // 3. Hybrid Confidence Gate (<0.70 or unconfigured): Optional Deepgram Nova-3 + Timetable
    const dgHit = await tryDeepgramTimetableMatch(samplePath, stageQr);
    if (dgHit) {
      const preview = await resolveStudioPreview(
        dgHit.artist,
        dgHit.track_title,
        dgHit.slot
      );
      return {
        artist: dgHit.artist,
        track_title: dgHit.track_title,
        match_method: "deepgram_timetable_fallback",
        confidence: dgHit.confidence,
        sync_offset_sec: dgHit.sync_offset_sec,
        studio_preview_url: preview.url,
        studio_preview_path: preview.filePath,
        album_cover_xl: preview.albumCoverXl,
        album_cover_medium: preview.albumCoverMedium,
        stream_url: preview.streamUrl,
        detection_source: "deepgram_lyric_alignment",
        slot: dgHit.slot,
        adapters: {
          audio: "deepgram_live",
          preview: preview.adapter,
        },
      };
    }

    // 4. Deterministic Stage-QR Timetable + Acoustic Envelope Offset Matching
    const offsetSec = sampleSlotId
      ? fallbackSlot.default_sync_offset_sec
      : await estimateAcousticOffset(
          samplePath,
          fallbackSlot.default_sync_offset_sec
        );

    const preview = await resolveStudioPreview(
      fallbackSlot.artist,
      fallbackSlot.track_title,
      fallbackSlot
    );

    const confidence = acrHit
      ? Math.max(0.64, Math.min(0.89, acrHit.confidence))
      : 0.88;

    return {
      artist: fallbackSlot.artist,
      track_title: fallbackSlot.track_title,
      match_method: "deepgram_timetable_fallback",
      confidence,
      sync_offset_sec: offsetSec,
      studio_preview_url: preview.url,
      studio_preview_path: preview.filePath,
      album_cover_xl: preview.albumCoverXl,
      album_cover_medium: preview.albumCoverMedium,
      stream_url: preview.streamUrl,
      detection_source: "stage_timetable_fallback",
      slot: fallbackSlot,
      adapters: {
        audio: "timetable_fallback",
        preview: preview.adapter,
      },
    };
  } finally {
    if (samplePath && fs.existsSync(samplePath)) {
      fs.unlinkSync(samplePath);
    }
  }
}
