import { NextRequest } from "next/server";
import type { CatalogTrack } from "@/lib/pipeline/audio-match";
import { loadStageTimetable } from "@/lib/timetable";
import { jsonNoStore, safeJsonParse } from "@/lib/social/http";
import { enforceRateLimit } from "@/lib/social/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEEZER_API_ORIGIN = "https://api.deezer.com";
const MAX_DEEZER_JSON_BYTES = 1 * 1024 * 1024; // 1 MB cap against response-size bombs
const DEEZER_TIMEOUT_MS = 5_000;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const URL_SCHEME_PROBE_RE = /(?:^|\s)(?:https?|file|ftp|gopher|javascript|data|ws|wss):\/\//i;
const JAVASCRIPT_OR_DATA_RE = /\b(?:javascript|data|vbscript)\s*:/i;

interface DeezerTrackHit {
  id?: number;
  title?: string;
  title_short?: string;
  duration?: number;
  preview?: string;
  link?: string;
  artist?: { name?: string };
  album?: { title?: string; cover_xl?: string; cover_medium?: string };
}

export function sanitizeTrackSearchQuery(raw: string): {
  ok: true;
  query: string;
} | {
  ok: false;
  error: string;
} {
  const stripped = raw.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  if (URL_SCHEME_PROBE_RE.test(stripped) || JAVASCRIPT_OR_DATA_RE.test(stripped)) {
    return { ok: false, error: "Invalid track search query." };
  }
  return { ok: true, query: stripped.slice(0, 100) };
}

function isAllowedHostUrl(
  raw: string | undefined,
  allowedSuffixes: readonly string[]
): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    if (parsed.username || parsed.password) return undefined;
    if (parsed.port && parsed.port !== "443" && parsed.port !== "80") {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    const ok = allowedSuffixes.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
    return ok ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

async function readResponseTextCapped(
  res: Response,
  maxBytes: number
): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf-8");
}

function slugifyTrack(artist: string, trackTitle: string): string {
  return `${artist}-${trackTitle}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function localTimetableSearch(
  query: string,
  limit: number
): { tracks: CatalogTrack[]; source: "local_fallback" } {
  const tt = loadStageTimetable();
  const qLower = query.toLowerCase();
  const slots = qLower
    ? tt.slots.filter(
        (s) =>
          s.artist.toLowerCase().includes(qLower) ||
          s.track_title.toLowerCase().includes(qLower)
      )
    : tt.slots;

  return {
    source: "local_fallback",
    tracks: slots.slice(0, limit).map((slot) => ({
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

async function safeSearchDeezer(
  query: string,
  limit: number
): Promise<{ tracks: CatalogTrack[]; source: "deezer_live" | "local_fallback" }> {
  if (!query || process.env.ENCORECUT_OFFLINE === "1") {
    return localTimetableSearch(query, limit);
  }

  const upstream = new URL("/search", DEEZER_API_ORIGIN);
  upstream.searchParams.set("q", query);
  upstream.searchParams.set("limit", String(limit));
  if (upstream.origin !== DEEZER_API_ORIGIN) {
    return localTimetableSearch(query, limit);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEEZER_TIMEOUT_MS);
  try {
    const res = await fetch(upstream.toString(), {
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });

    if (res.ok) {
      const rawText = await readResponseTextCapped(res, MAX_DEEZER_JSON_BYTES);
      if (rawText !== null) {
        const json = safeJsonParse<{ data?: DeezerTrackHit[] }>(rawText);
        const tracks: CatalogTrack[] = [];
        for (const item of json.data ?? []) {
          const previewUrl = isAllowedHostUrl(item.preview, ["dzcdn.net"]);
          if (!previewUrl || !item.title || !item.artist?.name) continue;
          tracks.push({
            id: `dz_${item.id ?? slugifyTrack(item.artist.name, item.title)}`,
            artist: item.artist.name,
            track_title: item.title_short || item.title,
            album_title: item.album?.title,
            duration_sec: item.duration,
            preview_url: previewUrl,
            album_cover_medium: isAllowedHostUrl(item.album?.cover_medium, [
              "dzcdn.net",
              "deezer.com",
            ]),
            album_cover_xl: isAllowedHostUrl(item.album?.cover_xl, [
              "dzcdn.net",
              "deezer.com",
            ]),
            stream_url: isAllowedHostUrl(item.link, ["deezer.com"]),
            source: "deezer_live",
          });
        }
        if (tracks.length > 0) {
          return { tracks, source: "deezer_live" };
        }
      }
    }
  } catch {
    // Offline, timed out, redirected, or rate-limited -> fall back to local timetable
  } finally {
    clearTimeout(timer);
  }

  return localTimetableSearch(query, limit);
}

export async function GET(req: NextRequest) {
  try {
    const limited = enforceRateLimit(req, "tracks:search");
    if (limited) return limited;

    const { searchParams } = new URL(req.url);
    const sanitized = sanitizeTrackSearchQuery(searchParams.get("q") ?? "");
    if (!sanitized.ok) {
      return jsonNoStore(
        { tracks: [], source: "local_fallback", error: sanitized.error },
        400
      );
    }

    const limitRaw = Number(searchParams.get("limit") ?? "8");
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(12, Math.round(limitRaw)))
      : 8;

    const result = await safeSearchDeezer(sanitized.query, limit);
    return jsonNoStore(result);
  } catch {
    return jsonNoStore(
      {
        tracks: [],
        source: "local_fallback",
        error: "Track catalog is temporarily unavailable.",
      },
      500
    );
  }
}
