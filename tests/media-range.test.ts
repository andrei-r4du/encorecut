import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET, HEAD } from "@/app/api/media/[bucket]/[filename]/route";

describe("HTTP 206 Partial Content media streaming route", () => {
  it("returns 206 Partial Content with Accept-Ranges and exact Content-Range slice", async () => {
    const filePath = path.join(
      process.cwd(),
      "data",
      "runtime",
      "reels",
      "clip_seed_motans.mp4"
    );
    const totalSize = fs.statSync(filePath).size;

    const req = new NextRequest(
      "http://127.0.0.1:3000/api/media/reels/clip_seed_motans.mp4",
      {
        headers: {
          range: "bytes=0-1023",
        },
      }
    );

    const res = await GET(req, {
      params: Promise.resolve({
        bucket: "reels",
        filename: "clip_seed_motans.mp4",
      }),
    });

    expect(res.status).toBe(206);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-range")).toBe(
      `bytes 0-1023/${totalSize}`
    );
    expect(res.headers.get("content-length")).toBe("1024");
    expect(res.headers.get("content-type")).toBe("video/mp4");

    const buf = await res.arrayBuffer();
    expect(buf.byteLength).toBe(1024);
  });

  it("supports HEAD requests with Accept-Ranges: bytes", async () => {
    const req = new NextRequest(
      "http://127.0.0.1:3000/api/media/previews/the-motans.mp3",
      { method: "HEAD" }
    );
    const res = await HEAD(req, {
      params: Promise.resolve({
        bucket: "previews",
        filename: "the-motans.mp3",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
  });

  it("rejects invalid buckets and directory traversal attempts", async () => {
    const req = new NextRequest("http://127.0.0.1:3000/api/media/raw/..%2Fsecret");
    const res = await GET(req, {
      params: Promise.resolve({
        bucket: "raw",
        filename: "../package.json",
      }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 416 Range Not Satisfiable for empty Range: bytes=-", async () => {
    const filePath = path.join(
      process.cwd(),
      "data",
      "runtime",
      "reels",
      "clip_seed_motans.mp4"
    );
    const totalSize = fs.statSync(filePath).size;

    const req = new NextRequest(
      "http://127.0.0.1:3000/api/media/reels/clip_seed_motans.mp4",
      {
        headers: {
          range: "bytes=-",
        },
      }
    );

    const res = await GET(req, {
      params: Promise.resolve({
        bucket: "reels",
        filename: "clip_seed_motans.mp4",
      }),
    });

    expect(res.status).toBe(416);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-range")).toBe(`bytes */${totalSize}`);
  });

  it("seeds dedicated Swae Lee raw capture and rendered reel assets", () => {
    const swaeRaw = path.join(process.cwd(), "public", "seed", "raw", "swae-lee-raw.mp4");
    const swaeReel = path.join(
      process.cwd(),
      "data",
      "runtime",
      "reels",
      "clip_seed_swae.mp4"
    );
    expect(fs.existsSync(swaeRaw)).toBe(true);
    expect(fs.existsSync(swaeReel)).toBe(true);
  });
});
