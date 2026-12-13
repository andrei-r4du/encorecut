import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import Busboy from "busboy";
import {
  ALLOWED_AUDIO_EXTENSIONS,
  ALLOWED_VIDEO_EXTENSIONS,
} from "@/lib/ffmpeg/security";

/**
 * Streams a multipart/form-data request straight to disk.
 *
 * `req.formData()` buffers the whole body (up to 400 MB of concert clips) in memory, and a
 * chunked upload without Content-Length bypasses any pre-check. Here every file part is
 * piped to a temp file while its bytes are counted; the request is aborted the moment a
 * per-field or total limit is crossed, so memory stays flat whatever the client sends.
 *
 * Temp files live under data/runtime/uploads-tmp (same volume as data/runtime/raw, so the
 * pipeline can move them with a cheap rename). Call `cleanup()` when done.
 */

export interface DiskUploadFile {
  field: string;
  originalName: string;
  mimeType?: string;
  tempPath: string;
  size: number;
}

export interface DiskUpload {
  fields: Map<string, string>;
  files: DiskUploadFile[];
  cleanup(): void;
}

export interface DiskUploadLimits {
  /** Max bytes for the whole body (files + fields). */
  totalBytes: number;
  /** Max bytes per file, by form field name. Files in other fields are rejected. */
  perField: Record<string, number>;
  /** Max number of file parts. */
  maxFiles: number;
  /** Human-readable label per field for error messages. */
  describe?: (field: string, name: string, limit: number) => string;
}

export class UploadError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 413
  ) {
    super(message);
  }
}

const TEMP_ROOT = path.resolve(process.cwd(), "data", "runtime", "uploads-tmp");
const MAX_FIELD_BYTES = 64 * 1024;
const SAFE_TEMP_EXTENSIONS = new Set([
  ...ALLOWED_VIDEO_EXTENSIONS,
  ...ALLOWED_AUDIO_EXTENSIONS,
]);

let lastSweep = 0;
/** Removes temp dirs left behind by a crash or restart mid-upload (older than 1 h). */
function sweepStaleUploads(): void {
  const now = Date.now();
  if (now - lastSweep < 10 * 60_000) return;
  lastSweep = now;
  try {
    for (const name of fs.readdirSync(TEMP_ROOT)) {
      const p = path.join(TEMP_ROOT, name);
      try {
        if (now - fs.statSync(p).mtimeMs > 3600_000) {
          fs.rmSync(p, { recursive: true, force: true });
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // TEMP_ROOT does not exist yet
  }
}

export async function parseMultipartToDisk(
  req: Request,
  limits: DiskUploadLimits
): Promise<DiskUpload> {
  if (!req.body) throw new UploadError("Empty upload.", 400);

  sweepStaleUploads();
  const dir = path.join(TEMP_ROOT, `up_${Date.now()}_${crypto.randomUUID()}`);
  fs.mkdirSync(dir, { recursive: true });
  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup
    }
  };

  const fields = new Map<string, string>();
  const files: DiskUploadFile[] = [];
  const activeWriteStreams = new Set<fs.WriteStream>();
  let totalBytes = 0;

  let bb: Busboy.Busboy;
  try {
    bb = Busboy({
      headers: Object.fromEntries(req.headers.entries()),
      limits: {
        fieldSize: MAX_FIELD_BYTES,
        fields: 64,
        files: limits.maxFiles + 1,
      },
    });
  } catch {
    cleanup();
    throw new UploadError("Malformed multipart upload.", 400);
  }

  const source = Readable.fromWeb(
    req.body as import("node:stream/web").ReadableStream<Uint8Array>
  );
  const pendingWrites: Promise<void>[] = [];
  let failure: UploadError | null = null;

  const fail = (err: UploadError) => {
    if (failure) return;
    failure = err;
    // Stop reading the network body right away; the rest is never buffered.
    source.destroy();
    bb.destroy();
    for (const ws of activeWriteStreams) {
      ws.destroy();
    }
  };

  const done = new Promise<void>((resolve, reject) => {
    bb.on("field", (name, value, info) => {
      if (info.valueTruncated) {
        fail(new UploadError(`Form field "${name}" is too long.`, 400));
        return;
      }
      totalBytes += Buffer.byteLength(value, "utf8");
      if (totalBytes > limits.totalBytes) {
        fail(
          new UploadError(
            `Upload too large. Maximum total upload size is ${Math.max(1, Math.round(limits.totalBytes / 1048576))} MB.`,
            413
          )
        );
        return;
      }
      if (!fields.has(name)) fields.set(name, value);
    });

    bb.on("file", (field, stream, info) => {
      // A part cut short by an abort errors with "Unexpected end of file"; that is
      // expected here and must not surface as an unhandled stream error.
      stream.on("error", () => undefined);
      const limit = limits.perField[field];
      if (limit === undefined || failure) {
        stream.resume(); // unknown field: drain and ignore
        return;
      }
      if (files.length >= limits.maxFiles) {
        stream.resume();
        fail(new UploadError(`Too many files (max ${limits.maxFiles}).`, 400));
        return;
      }
      const rawName = (info.filename || "upload.bin").replace(/[\0\r\n]/g, "");
      const originalName = path.basename(rawName) || "upload.bin";
      const rawExt = path.extname(originalName).toLowerCase();
      // Only ever write allowlisted media extensions on disk; never attacker-chosen .m3u8/.html/etc.
      const safeExt = SAFE_TEMP_EXTENSIONS.has(rawExt) ? rawExt : ".bin";
      const tempPath = path.join(dir, `${files.length}_${crypto.randomUUID()}${safeExt}`);
      const mimeType = typeof info.mimeType === "string" ? info.mimeType.trim() : undefined;
      const entry: DiskUploadFile = {
        field,
        originalName,
        mimeType,
        tempPath,
        size: 0,
      };
      files.push(entry);

      stream.on("data", (chunk: Buffer) => {
        entry.size += chunk.byteLength;
        totalBytes += chunk.byteLength;
        if (entry.size > limit) {
          fail(
            new UploadError(
              limits.describe?.(field, originalName, limit) ??
                `"${originalName}" exceeds the ${Math.round(limit / 1048576)} MB limit.`,
              413
            )
          );
        } else if (totalBytes > limits.totalBytes) {
          fail(
            new UploadError(
              `Upload too large. Maximum total upload size is ${Math.round(limits.totalBytes / 1048576)} MB.`,
              413
            )
          );
        }
      });

      const ws = fs.createWriteStream(tempPath, { flags: "wx" });
      activeWriteStreams.add(ws);
      pendingWrites.push(
        pipeline(stream, ws)
          .catch((err) => {
            if (!failure) {
              fail(
                new UploadError(
                  `Upload interrupted: ${(err as Error).message}`,
                  400
                )
              );
            }
          })
          .finally(() => {
            activeWriteStreams.delete(ws);
          })
      );
    });

    bb.on("fieldsLimit", () =>
      fail(new UploadError("Too many form fields in upload.", 400))
    );
    bb.on("filesLimit", () =>
      fail(new UploadError(`Too many files (max ${limits.maxFiles}).`, 400))
    );
    bb.on("error", (err) => reject(err));
    bb.on("close", () => resolve());
    source.on("error", (err) => {
      if (!failure) reject(err);
      else resolve();
    });
    bb.on("finish", () => resolve());
  });

  source.pipe(bb);

  try {
    await done;
    await Promise.all(pendingWrites);
  } catch (err) {
    cleanup();
    if (failure) throw failure;
    throw new UploadError(
      `Malformed multipart upload: ${(err as Error).message}`,
      400
    );
  }
  if (failure) {
    cleanup();
    throw failure;
  }
  return { fields, files, cleanup };
}

/** Moves (or copies across volumes) an uploaded temp file to its final location. */
export function moveUploadedFile(tempPath: string, dest: string): void {
  const resolvedTemp = path.resolve(tempPath);
  const tempPrefix = TEMP_ROOT.endsWith(path.sep)
    ? TEMP_ROOT
    : `${TEMP_ROOT}${path.sep}`;
  const inTemp =
    process.platform === "win32"
      ? resolvedTemp.toLowerCase().startsWith(tempPrefix.toLowerCase())
      : resolvedTemp.startsWith(tempPrefix);
  if (!inTemp) {
    throw new Error("Refusing to move file outside upload staging directory.");
  }

  const runtimeRoot = path.resolve(process.cwd(), "data", "runtime");
  const resolvedDest = path.resolve(dest);
  const runtimePrefix = runtimeRoot.endsWith(path.sep)
    ? runtimeRoot
    : `${runtimeRoot}${path.sep}`;
  const inRuntime =
    process.platform === "win32"
      ? resolvedDest.toLowerCase().startsWith(runtimePrefix.toLowerCase())
      : resolvedDest.startsWith(runtimePrefix);
  if (!inRuntime) {
    throw new Error("Refusing to move uploaded file outside runtime directory.");
  }

  try {
    fs.renameSync(resolvedTemp, resolvedDest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    fs.copyFileSync(resolvedTemp, resolvedDest);
    fs.rmSync(resolvedTemp, { force: true });
  }
}
