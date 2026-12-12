import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import Busboy from "busboy";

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

const TEMP_ROOT = path.join(process.cwd(), "data", "runtime", "uploads-tmp");
const MAX_FIELD_BYTES = 64 * 1024;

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
        if (now - fs.statSync(p).mtimeMs > 3600_000) fs.rmSync(p, { recursive: true, force: true });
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
  const dir = path.join(TEMP_ROOT, `up_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`);
  fs.mkdirSync(dir, { recursive: true });
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });

  const fields = new Map<string, string>();
  const files: DiskUploadFile[] = [];
  let totalBytes = 0;

  let bb: Busboy.Busboy;
  try {
    bb = Busboy({
      headers: Object.fromEntries(req.headers.entries()),
      limits: { fieldSize: MAX_FIELD_BYTES, fields: 64, files: limits.maxFiles + 1 },
    });
  } catch {
    cleanup();
    throw new UploadError("Malformed multipart upload.", 400);
  }

  const source = Readable.fromWeb(req.body as import("node:stream/web").ReadableStream<Uint8Array>);
  const pendingWrites: Promise<void>[] = [];
  let failure: UploadError | null = null;

  const fail = (err: UploadError) => {
    if (failure) return;
    failure = err;
    // Stop reading the network body right away; the rest is never buffered.
    source.destroy();
    bb.destroy();
  };

  const done = new Promise<void>((resolve, reject) => {
    bb.on("field", (name, value, info) => {
      if (info.valueTruncated) {
        fail(new UploadError(`Form field "${name}" is too long.`, 400));
        return;
      }
      totalBytes += value.length;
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
      const originalName = path.basename(info.filename || "upload.bin");
      const ext = path.extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 8);
      const tempPath = path.join(dir, `${files.length}_${crypto.randomBytes(3).toString("hex")}${ext}`);
      const entry: DiskUploadFile = { field, originalName, tempPath, size: 0 };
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
      pendingWrites.push(
        pipeline(stream, fs.createWriteStream(tempPath)).catch((err) => {
          if (!failure) fail(new UploadError(`Upload interrupted: ${(err as Error).message}`, 400));
        })
      );
    });

    bb.on("filesLimit", () => fail(new UploadError(`Too many files (max ${limits.maxFiles}).`, 400)));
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
    throw new UploadError(`Malformed multipart upload: ${(err as Error).message}`, 400);
  }
  if (failure) {
    cleanup();
    throw failure;
  }
  return { fields, files, cleanup };
}

/** Moves (or copies across volumes) an uploaded temp file to its final location. */
export function moveUploadedFile(tempPath: string, dest: string): void {
  try {
    fs.renameSync(tempPath, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    fs.copyFileSync(tempPath, dest);
    fs.rmSync(tempPath, { force: true });
  }
}
