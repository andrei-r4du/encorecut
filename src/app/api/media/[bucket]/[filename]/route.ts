import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import {
  isValidBucket,
  resolveBucketFilePath,
} from "@/lib/media-paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".mp3") return "audio/mpeg";
  if (ext === ".webm") return "video/webm";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".m4a") return "audio/mp4";
  if (ext === ".wav") return "audio/wav";
  if (ext === ".ogg") return "audio/ogg";
  if (ext === ".flac") return "audio/flac";
  if (ext === ".aac") return "audio/aac";
  return "application/octet-stream";
}

/**
 * Pull-based Node -> Web stream adapter. The file is read only as fast as the client
 * consumes it (backpressure): a phone on a slow network no longer makes the server buffer
 * the whole remaining video in memory, and a cancelled request stops disk reads at once.
 */
function nodeStreamToWeb(
  stream: fs.ReadStream
): ReadableStream<Uint8Array> {
  let closed = false;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        stream.pause();
        stream.on("data", (chunk: Buffer | string) => {
          if (closed) return;
          const bytes =
            typeof chunk === "string"
              ? Buffer.from(chunk)
              : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          try {
            controller.enqueue(bytes);
          } catch {
            closed = true;
            stream.destroy();
            return;
          }
          // Queue full: stop reading until the consumer pulls again.
          if ((controller.desiredSize ?? 0) <= 0) stream.pause();
        });
        stream.on("end", () => {
          if (closed) return;
          closed = true;
          try {
            controller.close();
          } catch {
            // Stream already cancelled by client
          }
        });
        stream.on("error", (err) => {
          if (closed) return;
          closed = true;
          try {
            controller.error(err);
          } catch {
            // Stream already cancelled by client
          }
        });
      },
      pull() {
        if (!closed) stream.resume();
      },
      cancel() {
        closed = true;
        stream.destroy();
      },
    },
    // Buffer at most ~4 file chunks (4 x 64 KB) ahead of the network.
    { highWaterMark: 4 }
  );
}

async function resolveFile(
  context: { params: Promise<{ bucket: string; filename: string }> }
): Promise<{ filePath: string; size: number; contentType: string } | NextResponse> {
  const { bucket, filename } = await context.params;
  if (!isValidBucket(bucket)) {
    return NextResponse.json({ error: "Invalid media bucket" }, { status: 400 });
  }
  if (
    !filename ||
    filename === "." ||
    filename === ".." ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("\0") ||
    filename.includes("%")
  ) {
    return NextResponse.json({ error: "Media file not found" }, { status: 404 });
  }
  const filePath = resolveBucketFilePath(bucket, filename);
  if (!filePath) {
    return NextResponse.json({ error: "Media file not found" }, { status: 404 });
  }
  // Single guarded stat instead of existsSync + statSync: the file can vanish
  // between the two calls, and an unguarded statSync throw would crash the
  // handler into a generic 500 HTML page instead of a clean JSON 404.
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return NextResponse.json({ error: "Media file not found" }, { status: 404 });
  }
  if (!stat.isFile()) {
    return NextResponse.json({ error: "Media file not found" }, { status: 404 });
  }
  return {
    filePath,
    size: stat.size,
    contentType: getContentType(filePath),
  };
}

export async function HEAD(
  _req: NextRequest,
  context: { params: Promise<{ bucket: string; filename: string }> }
) {
  const resolved = await resolveFile(context);
  if (resolved instanceof NextResponse) return resolved;

  return new NextResponse(null, {
    status: 200,
    headers: {
      "Content-Type": resolved.contentType,
      "Content-Length": String(resolved.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ bucket: string; filename: string }> }
) {
  const resolved = await resolveFile(context);
  if (resolved instanceof NextResponse) return resolved;

  const { filePath, size, contentType } = resolved;
  const rangeHeader = req.headers.get("range");

  if (rangeHeader) {
    const trimmedRange = rangeHeader.trim();
    const match =
      trimmedRange.length <= 128
        ? trimmedRange.match(/^bytes=(\d{0,16})-(\d{0,16})$/i)
        : null;
    if (!match) {
      return new NextResponse("Invalid Range", {
        status: 416,
        headers: {
          "Content-Range": `bytes */${size}`,
          "Accept-Ranges": "bytes",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const startStr = match[1];
    const endStr = match[2];

    if (startStr === "" && endStr === "") {
      return new NextResponse("Range Not Satisfiable", {
        status: 416,
        headers: {
          "Content-Range": `bytes */${size}`,
          "Accept-Ranges": "bytes",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    let start: number;
    let end: number;

    if (startStr === "" && endStr !== "") {
      // Suffix byte range: bytes=-500
      const suffixLen = Number.parseInt(endStr, 10);
      if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0 || size === 0) {
        return new NextResponse("Range Not Satisfiable", {
          status: 416,
          headers: {
            "Content-Range": `bytes */${size}`,
            "Accept-Ranges": "bytes",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      start = Math.max(0, size - suffixLen);
      end = size - 1;
    } else {
      start = Number.parseInt(startStr, 10);
      const parsedEnd = endStr === "" ? size - 1 : Number.parseInt(endStr, 10);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(parsedEnd)) {
        return new NextResponse("Range Not Satisfiable", {
          status: 416,
          headers: {
            "Content-Range": `bytes */${size}`,
            "Accept-Ranges": "bytes",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      end = Math.min(size - 1, parsedEnd);
    }

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= size ||
      end < start
    ) {
      return new NextResponse("Range Not Satisfiable", {
        status: 416,
        headers: {
          "Content-Range": `bytes */${size}`,
          "Accept-Ranges": "bytes",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const chunkSize = end - start + 1;
    const stream = fs.createReadStream(filePath, { start, end });

    return new NextResponse(nodeStreamToWeb(stream), {
      status: 206,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(chunkSize),
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const stream = fs.createReadStream(filePath);
  return new NextResponse(nodeStreamToWeb(stream), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
