import fs from "node:fs";
import path from "node:path";

export type MediaBucket = "previews" | "raw" | "reels" | "supercuts";

const ALLOWED_BUCKETS = new Set<MediaBucket>([
  "previews",
  "raw",
  "reels",
  "supercuts",
]);

export function isValidBucket(bucket: string): bucket is MediaBucket {
  return ALLOWED_BUCKETS.has(bucket as MediaBucket);
}

export function sanitizeFilename(filename: string): string | null {
  const base = path.basename(filename);
  if (!base || base !== filename || base.includes("..") || base.includes("\0")) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) {
    return null;
  }
  return base;
}

export function resolveBucketFilePath(
  bucket: MediaBucket,
  filename: string
): string | null {
  const safe = sanitizeFilename(filename);
  if (!safe) return null;

  const runtimeCandidate = path.join(
    process.cwd(),
    "data",
    "runtime",
    bucket,
    safe
  );
  if (fs.existsSync(runtimeCandidate)) return runtimeCandidate;

  if (bucket === "previews" || bucket === "raw") {
    const seedCandidate = path.join(process.cwd(), "public", "seed", bucket, safe);
    if (fs.existsSync(seedCandidate)) return seedCandidate;
  }

  return null;
}

export function resolveMediaFilePath(mediaUrl: string): string | null {
  const match = mediaUrl.match(/^\/api\/media\/([a-z]+)\/([a-zA-Z0-9._-]+)$/);
  if (!match) return null;
  const [, bucket, filename] = match;
  if (!isValidBucket(bucket)) return null;
  return resolveBucketFilePath(bucket, filename);
}
