import fs from "node:fs";
import path from "node:path";

export type MediaBucket = "previews" | "raw" | "reels" | "supercuts";

const ALLOWED_BUCKETS = new Set<MediaBucket>([
  "previews",
  "raw",
  "reels",
  "supercuts",
]);

const ALLOWED_SERVED_EXTENSIONS = new Set([
  ".mp4",
  ".mp3",
  ".webm",
  ".mov",
  ".m4a",
  ".wav",
  ".ogg",
  ".flac",
  ".aac",
]);

export function isValidBucket(bucket: string): bucket is MediaBucket {
  return ALLOWED_BUCKETS.has(bucket as MediaBucket);
}

/**
 * Strict filename sanitizer preventing path traversal (`../`, `%2e%2e%2f`),
 * dotfiles, NUL bytes, path separators, absolute paths, and non-media files.
 */
export function sanitizeFilename(filename: string): string | null {
  if (typeof filename !== "string" || !filename || filename.length > 200) {
    return null;
  }
  if (
    filename.includes("\0") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("..") ||
    filename.includes("%") ||
    filename.startsWith(".") ||
    path.isAbsolute(filename)
  ) {
    return null;
  }
  const base = path.basename(filename);
  if (!base || base !== filename || base === "." || base === "..") {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) {
    return null;
  }
  const ext = path.extname(base).toLowerCase();
  if (!ALLOWED_SERVED_EXTENSIONS.has(ext)) {
    return null;
  }
  return base;
}

/**
 * Verifies that `candidatePath` exists as a regular file and that its canonical
 * realpath stays strictly inside `rootDir` (blocks `../` and symlink escapes).
 */
export function resolveContainedFile(
  rootDir: string,
  safeFilename: string
): string | null {
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, safeFilename);
  const rootPrefix = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : `${resolvedRoot}${path.sep}`;

  if (!candidate.startsWith(rootPrefix)) {
    return null;
  }

  let realRoot: string;
  let realCandidate: string;
  let stat: fs.Stats;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
    realCandidate = fs.realpathSync(candidate);
    stat = fs.statSync(realCandidate);
  } catch {
    return null;
  }

  if (!stat.isFile()) {
    return null;
  }

  const realRootPrefix = realRoot.endsWith(path.sep)
    ? realRoot
    : `${realRoot}${path.sep}`;
  // On case-insensitive filesystems (Windows), normalize case for prefix containment
  if (process.platform === "win32") {
    if (!realCandidate.toLowerCase().startsWith(realRootPrefix.toLowerCase())) {
      return null;
    }
  } else if (!realCandidate.startsWith(realRootPrefix)) {
    return null;
  }

  return realCandidate;
}

export function resolveBucketFilePath(
  bucket: MediaBucket,
  filename: string
): string | null {
  if (!isValidBucket(bucket)) return null;
  const safe = sanitizeFilename(filename);
  if (!safe) return null;

  const runtimeRoot = path.resolve(process.cwd(), "data", "runtime", bucket);
  const runtimeResolved = resolveContainedFile(runtimeRoot, safe);
  if (runtimeResolved) return runtimeResolved;

  if (bucket === "previews" || bucket === "raw") {
    const seedRoot = path.resolve(process.cwd(), "public", "seed", bucket);
    const seedResolved = resolveContainedFile(seedRoot, safe);
    if (seedResolved) return seedResolved;
  }

  return null;
}

export function resolveMediaFilePath(mediaUrl: string): string | null {
  if (typeof mediaUrl !== "string") return null;
  const cleanUrl = mediaUrl.split("?")[0] ?? "";
  const match = cleanUrl.match(/^\/api\/media\/([a-z]+)\/([a-zA-Z0-9._-]+)$/);
  if (!match) return null;
  const [, bucket, filename] = match;
  if (!isValidBucket(bucket)) return null;
  return resolveBucketFilePath(bucket, filename);
}
