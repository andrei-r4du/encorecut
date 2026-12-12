import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface StockFootageAsset {
  filePath: string;
  source: "custom_clip" | "pexels_stock" | "pixabay_stock";
  query?: string;
  providerId?: string;
}

const CUSTOM_CLIPS_DIR = path.join(process.cwd(), "custom-concert-clips");
const STOCK_CACHE_DIR = path.join(process.cwd(), "data", "runtime", "stock");

const DEFAULT_CONCERT_QUERIES = [
  "music festival crowd",
  "concert stage lights",
  "nightclub dj laser",
];

function ensureStockDir(): void {
  fs.mkdirSync(STOCK_CACHE_DIR, { recursive: true });
}

export function listCustomConcertClips(): string[] {
  if (!fs.existsSync(CUSTOM_CLIPS_DIR)) return [];
  return fs
    .readdirSync(CUSTOM_CLIPS_DIR)
    .filter((f) => f.toLowerCase().endsWith(".mp4"))
    .sort((a, b) => a.localeCompare(b))
    .map((f) => path.join(CUSTOM_CLIPS_DIR, f))
    .filter((p) => {
      try {
        return fs.statSync(p).size > 20_000;
      } catch {
        return false;
      }
    });
}

export function listCachedStockClips(): string[] {
  if (!fs.existsSync(STOCK_CACHE_DIR)) return [];
  return fs
    .readdirSync(STOCK_CACHE_DIR)
    .filter((f) => f.toLowerCase().endsWith(".mp4"))
    .sort((a, b) => a.localeCompare(b))
    .map((f) => path.join(STOCK_CACHE_DIR, f))
    .filter((p) => {
      try {
        return fs.statSync(p).size > 50_000;
      } catch {
        return false;
      }
    });
}

async function downloadFileToCache(
  url: string,
  destPath: string,
  timeoutMs = 20_000
): Promise<boolean> {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 50_000) {
    return true;
  }
  // Keep the abort timer armed through the BODY read too: clearing it before
  // arrayBuffer() left a stalled CDN transfer hanging the render pipeline
  // forever, with no cap on how much gets buffered.
  const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return false;
    const declaredLength = Number(res.headers.get("content-length") ?? "0");
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > MAX_DOWNLOAD_BYTES
    ) {
      return false;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 50_000 || buf.byteLength > MAX_DOWNLOAD_BYTES) {
      return false;
    }

    ensureStockDir();
    const tmp = `${destPath}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, destPath);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

interface PexelsVideoFile {
  id: number;
  quality?: string;
  file_type?: string;
  width?: number;
  height?: number;
  link?: string;
}

interface PexelsVideoHit {
  id: number;
  duration?: number;
  video_files?: PexelsVideoFile[];
}

function pickBestPexelsFile(files: PexelsVideoFile[] = []): PexelsVideoFile | null {
  const mp4s = files.filter(
    (f) => f.file_type === "video/mp4" && typeof f.link === "string" && f.link.startsWith("http")
  );
  if (mp4s.length === 0) return null;

  // Prefer portrait/HD MP4 between 720px and 1920px wide for fast, crisp compositing
  const scored = mp4s
    .map((f) => {
      const w = f.width ?? 0;
      const h = f.height ?? 0;
      let score = 0;
      if (h > w) score += 20;
      if (w >= 720 && w <= 1280) score += 15;
      else if (w > 1280 && w <= 1920) score += 10;
      else if (w >= 540) score += 6;
      if (f.quality === "hd") score += 5;
      return { file: f, score };
    })
    .sort((a, b) => b.score - a.score);

  return scored[0]?.file ?? mp4s[0];
}

async function fetchFromPexels(
  queries: string[],
  limit = 3
): Promise<StockFootageAsset[]> {
  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey || process.env.ENCORECUT_OFFLINE === "1") return [];

  ensureStockDir();
  const assets: StockFootageAsset[] = [];
  const seenIds = new Set<number>();

  for (const query of queries) {
    if (assets.length >= limit) break;

    const searchUrls = [
      // Pexels VIDEO API lives at /videos/search — the /v1/ prefix belongs to
      // the photos API only, so the portrait-priority search never resolved.
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=portrait&per_page=6`,
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=6`,
    ];

    for (const url of searchUrls) {
      if (assets.length >= limit) break;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(url, {
          headers: { Authorization: apiKey },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) continue;

        const json = (await res.json()) as { videos?: PexelsVideoHit[] };
        for (const video of json.videos ?? []) {
          if (assets.length >= limit) break;
          if (seenIds.has(video.id)) continue;
          const bestFile = pickBestPexelsFile(video.video_files);
          if (!bestFile?.link) continue;

          const destPath = path.join(STOCK_CACHE_DIR, `pexels-${video.id}.mp4`);
          const ok = await downloadFileToCache(bestFile.link, destPath);
          if (ok) {
            seenIds.add(video.id);
            assets.push({
              filePath: destPath,
              source: "pexels_stock",
              query,
              providerId: String(video.id),
            });
            break;
          }
        }
        if (assets.some((a) => a.query === query)) break;
      } catch {
        // Try fallback orientation/query
      }
    }
  }

  return assets;
}

interface PixabayVideoHit {
  id: number;
  videos?: {
    large?: { url?: string };
    medium?: { url?: string };
    small?: { url?: string };
  };
}

async function fetchFromPixabay(
  queries: string[],
  limit = 3
): Promise<StockFootageAsset[]> {
  const apiKey = process.env.PIXABAY_API_KEY?.trim();
  if (!apiKey || process.env.ENCORECUT_OFFLINE === "1") return [];

  ensureStockDir();
  const assets: StockFootageAsset[] = [];
  const seenIds = new Set<number>();

  for (const query of queries) {
    if (assets.length >= limit) break;
    try {
      const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=6`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;

      const json = (await res.json()) as { hits?: PixabayVideoHit[] };
      for (const hit of json.hits ?? []) {
        if (assets.length >= limit) break;
        if (seenIds.has(hit.id)) continue;
        const videoUrl =
          hit.videos?.medium?.url ||
          hit.videos?.large?.url ||
          hit.videos?.small?.url;
        if (!videoUrl) continue;

        const destPath = path.join(STOCK_CACHE_DIR, `pixabay-${hit.id}.mp4`);
        const ok = await downloadFileToCache(videoUrl, destPath);
        if (ok) {
          seenIds.add(hit.id);
          assets.push({
            filePath: destPath,
            source: "pixabay_stock",
            query,
            providerId: String(hit.id),
          });
          break;
        }
      }
    } catch {
      // Try next query
    }
  }

  return assets;
}

/**
 * Resolves real concert video footage in priority order:
 * 1. Local drop-in clips in custom-concert-clips/*.mp4
 * 2. Pexels Video API (cached under data/runtime/stock/)
 * 3. Pixabay Video API (cached under data/runtime/stock/)
 * 4. Previously cached stock MP4s under data/runtime/stock/
 */
export async function resolveConcertStockClips(params?: {
  artistHint?: string;
  queries?: string[];
  limit?: number;
}): Promise<StockFootageAsset[]> {
  const limit = params?.limit ?? 3;
  const queries = params?.queries ?? DEFAULT_CONCERT_QUERIES;

  // 1. User-supplied real concert clips in custom-concert-clips/
  const customClips = listCustomConcertClips();
  if (customClips.length > 0) {
    const artistToken = (params?.artistHint || "")
      .toLowerCase()
      .split(/\s+/)[0];
    const sorted = [...customClips].sort((a, b) => {
      if (!artistToken) return 0;
      const aMatch = path.basename(a).toLowerCase().includes(artistToken) ? 0 : 1;
      const bMatch = path.basename(b).toLowerCase().includes(artistToken) ? 0 : 1;
      return aMatch - bMatch;
    });
    return sorted.slice(0, limit).map((filePath) => ({
      filePath,
      source: "custom_clip" as const,
    }));
  }

  // 2. Pexels Video API if configured
  if (process.env.PEXELS_API_KEY?.trim()) {
    const pexels = await fetchFromPexels(queries, limit);
    if (pexels.length > 0) return pexels;
  }

  // 3. Pixabay Video API if configured
  if (process.env.PIXABAY_API_KEY?.trim()) {
    const pixabay = await fetchFromPixabay(queries, limit);
    if (pixabay.length > 0) return pixabay;
  }

  // 4. Reuse previously cached stock clips in data/runtime/stock/
  const cached = listCachedStockClips();
  if (cached.length > 0) {
    return cached.slice(0, limit).map((filePath) => ({
      filePath,
      source: path.basename(filePath).startsWith("pixabay-")
        ? ("pixabay_stock" as const)
        : ("pexels_stock" as const),
    }));
  }

  return [];
}

export function getStockFootageAdapterStatus(): {
  label: string;
  status: string;
} {
  if (listCustomConcertClips().length > 0) {
    return { label: "Concert Footage", status: "LIVE (CUSTOM CLIPS)" };
  }
  if (process.env.PEXELS_API_KEY?.trim()) {
    return { label: "Concert Footage", status: "LIVE (PEXELS)" };
  }
  if (process.env.PIXABAY_API_KEY?.trim()) {
    return { label: "Concert Footage", status: "LIVE (PIXABAY)" };
  }
  if (listCachedStockClips().length > 0) {
    return { label: "Concert Footage", status: "LIVE (STOCK CACHE)" };
  }
  return { label: "Concert Footage", status: "MULTI-CUT ENGINE" };
}
