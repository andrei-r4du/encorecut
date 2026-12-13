import fs from "node:fs";
import path from "node:path";
import type { ConcertSource, LiveConcert } from "@/modules/live-concerts/types";
import { accentFor } from "@/modules/live-concerts/shared";
import { safeJsonParse } from "@/lib/social/http";

/**
 * Concert sources. Every provider is optional and fails soft:
 *  - Ticketmaster Discovery (TICKETMASTER_API_KEY): concerts whose start time was in the
 *    last 4 h (= on stage now), local country + worldwide, with venue GPS for POV ranking.
 *  - YouTube Data API (YOUTUBE_API_KEY): music streams that are live right now, embeddable.
 *  - Recordings (LIVE_CONCERTS_RECORDINGS, default on): real concerts by real artists from
 *    data/live-recordings.json, played via YouTube embed and labelled "Recorded live".
 *  - Demo (LIVE_CONCERTS_DEMO): the festival's stage timetable with the seeded stage clips,
 *    clearly flagged demo, so the feature is explorable with zero keys.
 * Fan POV lives created in the app are merged in by the router.
 */

const RAW_HOME_COUNTRY = (process.env.LIVE_CONCERTS_HOME_COUNTRY || "RO").trim().toUpperCase();
export const HOME_COUNTRY = /^[A-Z]{2}$/.test(RAW_HOME_COUNTRY) ? RAW_HOME_COUNTRY : "RO";

const ALLOWED_PROVIDER_ORIGINS = new Set([
  "https://app.ticketmaster.com",
  "https://www.googleapis.com",
]);
const MAX_PROVIDER_JSON_BYTES = 2 * 1024 * 1024; // 2 MB cap
const YOUTUBE_VIDEO_ID_RE = /^[\w-]{11}$/;

function safeExternalHttpUrl(raw: string | undefined | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

const TM_TTL_MS = 3 * 60_000;
// search.list costs 100 quota units; 15 min keeps a single server under the free 10k/day.
const YT_TTL_MS = 15 * 60_000;
const ON_STAGE_WINDOW_MS = 4 * 3600_000;

const cache = new Map<string, { at: number; data: LiveConcert[] }>();
const inflight = new Map<string, Promise<LiveConcert[]>>();

async function cached(
  key: string,
  ttl: number,
  load: () => Promise<LiveConcert[]>
): Promise<LiveConcert[]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const running = inflight.get(key);
  if (running) return running;
  const p = load()
    .then((data) => {
      cache.set(key, { at: Date.now(), data });
      return data;
    })
    .catch(() => hit?.data ?? [])
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function readResponseTextCapped(
  res: Response,
  maxBytes: number
): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error("Upstream response exceeded size limit");
  }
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
      throw new Error("Upstream response exceeded size limit");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf-8");
}

async function getJson<T>(url: string, timeoutMs = 6000): Promise<T> {
  const parsed = new URL(url);
  if (!ALLOWED_PROVIDER_ORIGINS.has(parsed.origin)) {
    throw new Error("Disallowed upstream provider origin");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(parsed.toString(), {
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await readResponseTextCapped(res, MAX_PROVIDER_JSON_BYTES);
    return safeJsonParse<T>(text);
  } finally {
    clearTimeout(timer);
  }
}

const isoNoMs = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/* -------------------------------------------------------------- Ticketmaster */

interface TmEvent {
  id: string;
  name: string;
  url?: string;
  images?: Array<{ url: string; ratio?: string; width?: number }>;
  dates?: { start?: { dateTime?: string }; status?: { code?: string } };
  _embedded?: {
    venues?: Array<{
      name?: string;
      city?: { name?: string };
      country?: { countryCode?: string };
      location?: { latitude?: string; longitude?: string };
    }>;
  };
}

async function loadTicketmaster(apiKey: string): Promise<LiveConcert[]> {
  const now = Date.now();
  const base = new URLSearchParams({
    apikey: apiKey,
    classificationName: "music",
    startDateTime: isoNoMs(new Date(now - ON_STAGE_WINDOW_MS)),
    endDateTime: isoNoMs(new Date(now)),
    sort: "date,desc",
    size: "40",
  });
  const local = new URLSearchParams(base);
  local.set("countryCode", HOME_COUNTRY);

  const results = await Promise.allSettled([
    getJson<{ _embedded?: { events?: TmEvent[] } }>(
      `https://app.ticketmaster.com/discovery/v2/events.json?${local}`
    ),
    getJson<{ _embedded?: { events?: TmEvent[] } }>(
      `https://app.ticketmaster.com/discovery/v2/events.json?${base}`
    ),
  ]);

  const seen = new Set<string>();
  const out: LiveConcert[] = [];
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const ev of r.value._embedded?.events ?? []) {
      if (seen.has(ev.id)) continue;
      const status = ev.dates?.status?.code ?? "";
      if (/cancel|postpon|reschedul/i.test(status)) continue;
      const start = ev.dates?.start?.dateTime ? Date.parse(ev.dates.start.dateTime) : NaN;
      if (!Number.isFinite(start) || start > now || now - start > ON_STAGE_WINDOW_MS) continue;
      seen.add(ev.id);

      const venue = ev._embedded?.venues?.[0];
      const lat = Number(venue?.location?.latitude);
      const lng = Number(venue?.location?.longitude);
      const country = venue?.country?.countryCode?.toUpperCase();
      const image =
        ev.images?.filter((i) => i.ratio === "16_9").sort((a, b) => (a.width ?? 0) - (b.width ?? 0))
          .find((i) => (i.width ?? 0) >= 500) ?? ev.images?.[0];
      const id = `tm_${ev.id}`;
      out.push({
        id,
        title: ev.name,
        venue: venue?.name,
        city: venue?.city?.name,
        country,
        scope: country === HOME_COUNTRY ? "local" : "international",
        source: "ticketmaster",
        startedAt: new Date(start).toISOString(),
        eventUrl: safeExternalHttpUrl(ev.url),
        stage: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined,
        imageUrl: safeExternalHttpUrl(image?.url),
        accent: accentFor(id),
        povCount: 0,
        hottestPovId: null,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------- YouTube */

interface YtSearch {
  items?: Array<{
    id?: { videoId?: string };
    snippet?: {
      title?: string;
      channelTitle?: string;
      publishedAt?: string;
      thumbnails?: { medium?: { url?: string }; high?: { url?: string } };
    };
  }>;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

async function loadYouTube(apiKey: string): Promise<LiveConcert[]> {
  const params = new URLSearchParams({
    key: apiKey,
    part: "snippet",
    eventType: "live",
    type: "video",
    videoCategoryId: "10",
    videoEmbeddable: "true",
    safeSearch: "moderate",
    q: "live concert",
    maxResults: "12",
  });
  const json = await getJson<YtSearch>(`https://www.googleapis.com/youtube/v3/search?${params}`);
  return (json.items ?? [])
    .filter(
      (it) =>
        it.id?.videoId &&
        YOUTUBE_VIDEO_ID_RE.test(it.id.videoId) &&
        it.snippet?.title
    )
    .map((it) => {
      const videoId = it.id!.videoId!;
      const id = `yt_${videoId}`;
      return {
        id,
        title: decodeEntities(it.snippet!.title!).slice(0, 90),
        venue: it.snippet?.channelTitle ? decodeEntities(it.snippet.channelTitle) : undefined,
        scope: "international" as const,
        source: "youtube" as const,
        startedAt: it.snippet?.publishedAt,
        eventUrl: `https://www.youtube.com/watch?v=${videoId}`,
        stream: { kind: "youtube" as const, videoId },
        imageUrl: safeExternalHttpUrl(
          it.snippet?.thumbnails?.high?.url ?? it.snippet?.thumbnails?.medium?.url
        ),
        accent: accentFor(id),
        povCount: 0,
        hottestPovId: null,
      };
    });
}

/* ---------------------------------------------------------------- Recordings */

interface RecordingEntry {
  artist: string;
  event: string;
  venue?: string;
  city?: string;
  country?: string;
  recorded?: string;
  videoId: string;
  stage?: { lat: number; lng: number };
}

function loadRecordings(): LiveConcert[] {
  try {
    const file = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "data", "live-recordings.json"), "utf-8")
    ) as { recordings?: RecordingEntry[] };
    return (file.recordings ?? [])
      .filter((r) => r.artist && r.videoId && /^[\w-]{11}$/.test(r.videoId))
      .map((r) => {
        const id = `rec_${r.videoId}`;
        const country = r.country?.toUpperCase();
        return {
          id,
          title: `${r.artist} — ${r.event}`,
          venue: r.venue,
          city: r.city,
          country,
          scope: country === HOME_COUNTRY ? ("local" as const) : ("international" as const),
          source: "recording" as const,
          eventUrl: `https://www.youtube.com/watch?v=${r.videoId}`,
          stage: r.stage,
          stream: { kind: "youtube" as const, videoId: r.videoId },
          imageUrl: `https://i.ytimg.com/vi/${r.videoId}/hqdefault.jpg`,
          accent: accentFor(id),
          povCount: 0,
          hottestPovId: null,
          recorded: r.recorded || "Recorded",
        };
      });
  } catch {
    return [];
  }
}

/* ---------------------------------------------------------------------- Demo */

interface TimetableLite {
  stages?: Array<{ stage_qr: string; name?: string; location?: string }>;
  slots?: Array<{
    id: string;
    stage_qr: string;
    artist: string;
    track_title?: string;
    sample_raw_filename?: string;
    ticket_url?: string;
    album_cover_xl?: string;
  }>;
}

// Approximate stage GPS for the demo festival grounds (Black Sea coast).
const DEMO_STAGE_GPS: Record<string, { lat: number; lng: number }> = {
  main_stage: { lat: 43.9496, lng: 28.6369 },
  arena_stage: { lat: 43.9512, lng: 28.6342 },
  side_stage: { lat: 43.9481, lng: 28.6391 },
};

function loadDemo(): LiveConcert[] {
  try {
    const tt = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "data", "stage-timetable.json"), "utf-8")
    ) as TimetableLite;
    return (tt.slots ?? []).map((slot) => {
      const stage = tt.stages?.find((s) => s.stage_qr === slot.stage_qr);
      const id = `demo_${slot.id}`;
      return {
        id,
        title: slot.artist,
        venue: stage?.name ?? slot.stage_qr,
        city: stage?.location,
        country: HOME_COUNTRY,
        scope: "local" as const,
        source: "demo" as const,
        eventUrl: safeExternalHttpUrl(slot.ticket_url),
        stage: DEMO_STAGE_GPS[slot.stage_qr],
        stream: slot.sample_raw_filename
          ? { kind: "video" as const, url: `/api/media/raw/${slot.sample_raw_filename}` }
          : undefined,
        imageUrl: safeExternalHttpUrl(slot.album_cover_xl),
        accent: accentFor(id),
        povCount: 0,
        hottestPovId: null,
        demo: true,
      };
    });
  } catch {
    return [];
  }
}

/* --------------------------------------------------------------------- merge */

export async function loadProviderConcerts(): Promise<{
  concerts: LiveConcert[];
  sources: Record<ConcertSource, boolean>;
}> {
  const tmKey = process.env.TICKETMASTER_API_KEY?.trim();
  const ytKey = process.env.YOUTUBE_API_KEY?.trim();
  const demoMode = (process.env.LIVE_CONCERTS_DEMO || "auto").trim().toLowerCase();
  const recOn = (process.env.LIVE_CONCERTS_RECORDINGS || "on").trim().toLowerCase() !== "off";

  const [tm, yt] = await Promise.all([
    tmKey ? cached("tm", TM_TTL_MS, () => loadTicketmaster(tmKey)) : Promise.resolve([]),
    ytKey ? cached("yt", YT_TTL_MS, () => loadYouTube(ytKey)) : Promise.resolve([]),
  ]);

  const rec = recOn ? await cached("rec", 60_000, async () => loadRecordings()) : [];
  const real = [...tm, ...yt, ...rec];
  const useDemo = demoMode === "on" || (demoMode !== "off" && real.length === 0);
  const demo = useDemo ? await cached("demo", 60_000, async () => loadDemo()) : [];

  return {
    concerts: [...real, ...demo],
    sources: {
      ticketmaster: Boolean(tmKey),
      youtube: Boolean(ytKey),
      recording: rec.length > 0,
      fan_live: true,
      demo: useDemo,
    },
  };
}
