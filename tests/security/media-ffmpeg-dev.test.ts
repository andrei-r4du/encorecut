import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  isValidBucket,
  resolveBucketFilePath,
  resolveContainedFile,
  resolveMediaFilePath,
  sanitizeFilename,
} from "@/lib/media-paths";
import {
  assertSafeFfmpegArgs,
  assertSafeFfmpegPath,
  detectMediaMagicBytes,
  FFMPEG_SAFE_PROTOCOL_WHITELIST,
  injectProtocolWhitelist,
  isAllowedFfprobeFormat,
  isSafeHttpOrRelativeUrl,
  isTrustedExternalCdnUrl,
  validateUploadedMediaFile,
} from "@/lib/ffmpeg/security";
import { parseMultipartToDisk } from "@/lib/upload/multipart-to-disk";
import {
  DEFAULT_VISUAL_CONFIG,
  hasForbiddenPrototypeKey,
  mergeVisualConfig,
  VisualConfigSchema,
} from "@/lib/graphics-engine/visual-config";
import {
  GET as getVisualConfig,
  isLocalhostVisualConfigRequest,
  POST as postVisualConfig,
} from "@/app/api/dev/visual-config/route";
import {
  GET as getMedia,
  HEAD as headMedia,
} from "@/app/api/media/[bucket]/[filename]/route";
import { POST as postClip } from "@/app/api/clips/route";
import { PATCH as patchClip } from "@/app/api/clips/[id]/route";
import { POST as postSupercut } from "@/app/api/supercut/route";

describe("Security Regression: Path Traversal & Malformed Range Headers (/api/media)", () => {
  let tempRoot: string;
  let outsideFile: string;

  beforeAll(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-sec-media-"));
    const insideDir = path.join(tempRoot, "bucket");
    fs.mkdirSync(insideDir, { recursive: true });
    fs.writeFileSync(path.join(insideDir, "valid.mp4"), Buffer.from("00000018ftypmp42"));
    outsideFile = path.join(tempRoot, "secret.mp4");
    fs.writeFileSync(outsideFile, Buffer.from("secret-outside-data"));
  });

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("sanitizeFilename blocks traversal, URL-encoded escapes, dotfiles, NUL bytes, absolute paths, and non-media files", () => {
    expect(sanitizeFilename("clip_01.mp4")).toBe("clip_01.mp4");
    expect(sanitizeFilename("track-preview.mp3")).toBe("track-preview.mp3");

    const blocked = [
      "../package.json",
      "..\\package.json",
      "%2e%2e%2fpackage.json",
      "%2e%2e%5csecret.mp4",
      "clip.mp4\0.jpg",
      ".",
      "..",
      ".env",
      ".env.local",
      ".hidden.mp4",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      "subdir/clip.mp4",
      "deezer-v2-cache.json",
      "index.html",
      "a".repeat(201) + ".mp4",
      "",
    ];

    for (const name of blocked) {
      expect(sanitizeFilename(name)).toBeNull();
    }

    expect(isValidBucket("reels")).toBe(true);
    expect(isValidBucket("../etc")).toBe(false);
    expect(resolveBucketFilePath("raw", "../package.json")).toBeNull();
    expect(resolveMediaFilePath("/api/media/raw/..%2fpackage.json")).toBeNull();
    expect(resolveMediaFilePath("/api/media/previews/deezer-v2-1.json")).toBeNull();
  });

  it("resolveContainedFile enforces directory containment and rejects symlink escapes", () => {
    const insideDir = path.join(tempRoot, "bucket");
    expect(resolveContainedFile(insideDir, "valid.mp4")).toBeTruthy();
    expect(resolveContainedFile(insideDir, "../secret.mp4")).toBeNull();

    // Test symlink escape protection when OS permissions allow symlink creation
    const symlinkPath = path.join(insideDir, "escape.mp4");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideFile, symlinkPath);
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode / admin privilege may reject symlinks
    }
    if (symlinkCreated) {
      expect(resolveContainedFile(insideDir, "escape.mp4")).toBeNull();
    }
  });

  it("rejects traversal and malformed/out-of-bounds Range headers on /api/media with nosniff", async () => {
    const invalidBucket = await getMedia(
      new NextRequest("http://127.0.0.1:3000/api/media/etc/passwd"),
      { params: Promise.resolve({ bucket: "etc", filename: "passwd" }) }
    );
    expect(invalidBucket.status).toBe(400);

    for (const badName of [
      "../package.json",
      "%2e%2e%2fpackage.json",
      "clip.mp4\0",
      ".env.local",
    ]) {
      const res = await getMedia(
        new NextRequest("http://127.0.0.1:3000/api/media/reels/bad"),
        { params: Promise.resolve({ bucket: "reels", filename: badName }) }
      );
      expect(res.status).toBe(404);
    }

    const validFile = "clip_show_01_coldplay-viva-la-vida.mp4";
    const headRes = await headMedia(
      new NextRequest(`http://127.0.0.1:3000/api/media/reels/${validFile}`, {
        method: "HEAD",
      }),
      { params: Promise.resolve({ bucket: "reels", filename: validFile }) }
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("accept-ranges")).toBe("bytes");
    expect(headRes.headers.get("x-content-type-options")).toBe("nosniff");

    const badRanges = [
      "bytes=-",
      "bytes=-0",
      "bytes=500-100",
      "bytes=99999999999999-999999999999999",
      "bytes=0-1, 2-3",
      "items=0-10",
      `bytes=0-${"9".repeat(200)}`,
    ];

    for (const range of badRanges) {
      const res = await getMedia(
        new NextRequest(`http://127.0.0.1:3000/api/media/reels/${validFile}`, {
          headers: { range },
        }),
        { params: Promise.resolve({ bucket: "reels", filename: validFile }) }
      );
      expect(res.status).toBe(416);
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});

describe("Security Regression: FFmpeg Injection, Protocol Whitelist & Upload Validation", () => {
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-sec-ffmpeg-"));
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks CLI flag injection, NUL/CRLF bytes, and network/concat protocols in FFmpeg paths & args", () => {
    expect(() => assertSafeFfmpegPath("-filter_complex")).toThrow();
    expect(() => assertSafeFfmpegPath("http://169.254.169.254/latest")).toThrow();
    expect(() => assertSafeFfmpegPath("concat:/etc/passwd|/etc/hosts")).toThrow();
    expect(() => assertSafeFfmpegPath("subfile,,start,0,,:file.mp4")).toThrow();
    expect(() => assertSafeFfmpegPath("file:///etc/passwd")).toThrow();
    expect(() => assertSafeFfmpegPath("clip.mp4\0.txt")).toThrow();
    expect(() => assertSafeFfmpegPath("clip.mp4\n-y")).toThrow();

    expect(() =>
      assertSafeFfmpegArgs(["-i", "http://evil.example/ssrf.m3u8", "out.mp4"])
    ).toThrow();
    expect(() =>
      assertSafeFfmpegArgs(["-i", "concat:a.mp4|b.mp4", "out.mp4"])
    ).toThrow();
    expect(() =>
      assertSafeFfmpegArgs(["-i", "-malicious-flag", "out.mp4"])
    ).toThrow();
    expect(() =>
      assertSafeFfmpegArgs([
        "-protocol_whitelist",
        "file,http,https,tcp",
        "-i",
        "clip.mp4",
      ])
    ).toThrow();
    expect(() =>
      assertSafeFfmpegArgs(["-i", "clip.mp4\0", "out.mp4"])
    ).toThrow();

    // Lavfi synthetic generators remain allowed without throwing
    expect(() =>
      assertSafeFfmpegArgs(["-f", "lavfi", "-i", "aevalsrc=0:d=1", "out.mp3"])
    ).not.toThrow();

    // injectProtocolWhitelist automatically prepends -protocol_whitelist file,pipe before local -i
    const safeArgs = injectProtocolWhitelist(["-y", "-i", "input.mp4", "output.mp4"]);
    const iIdx = safeArgs.indexOf("-i");
    expect(safeArgs[iIdx - 2]).toBe("-protocol_whitelist");
    expect(safeArgs[iIdx - 1]).toBe(FFMPEG_SAFE_PROTOCOL_WHITELIST);
  });

  it("rejects disguised HLS playlists, ffconcat scripts, HTML/SVG files, and forbidden MIME/demuxers", () => {
    const m3u8Path = path.join(tmpDir, "evil.mp4");
    fs.writeFileSync(
      m3u8Path,
      "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\nhttp://169.254.169.254/latest/meta-data/\n"
    );
    expect(detectMediaMagicBytes(m3u8Path)).toBe("playlist_or_text");
    expect(validateUploadedMediaFile(m3u8Path, "video", "video/mp4")).toEqual({
      ok: false,
      reason: "playlist_rejected",
    });

    const ffconcatPath = path.join(tmpDir, "concat.mp4");
    fs.writeFileSync(ffconcatPath, "ffconcat version 1.0\nfile '/etc/passwd'\n");
    expect(detectMediaMagicBytes(ffconcatPath)).toBe("playlist_or_text");
    expect(validateUploadedMediaFile(ffconcatPath, "video", "video/mp4")).toEqual({
      ok: false,
      reason: "playlist_rejected",
    });

    const svgPath = path.join(tmpDir, "xss.mp4");
    fs.writeFileSync(svgPath, "<svg onload=alert(1)></svg>");
    expect(validateUploadedMediaFile(svgPath, "video", "image/svg+xml")).toEqual({
      ok: false,
      reason: "forbidden_mime",
    });
    expect(validateUploadedMediaFile(svgPath, "video", "video/mp4")).toEqual({
      ok: false,
      reason: "playlist_rejected",
    });

    const validMp4Path = path.join(tmpDir, "real.mp4");
    fs.writeFileSync(
      validMp4Path,
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    );
    expect(validateUploadedMediaFile(validMp4Path, "video", "video/mp4")).toEqual({
      ok: true,
      magic: "isobmff",
    });
    expect(
      validateUploadedMediaFile(validMp4Path, "video", "application/vnd.apple.mpegurl")
    ).toEqual({
      ok: false,
      reason: "forbidden_mime",
    });

    const validMp3Path = path.join(tmpDir, "real.mp3");
    fs.writeFileSync(validMp3Path, Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]));
    expect(validateUploadedMediaFile(validMp3Path, "audio", "audio/mpeg")).toEqual({
      ok: true,
      magic: "audio",
    });
    expect(validateUploadedMediaFile(validMp3Path, "video", "video/mp4")).toEqual({
      ok: false,
      reason: "audio_only",
    });

    expect(isAllowedFfprobeFormat("mov,mp4,m4a,3gp,3g2,mj2", "video")).toBe(true);
    expect(isAllowedFfprobeFormat("mp3", "audio")).toBe(true);
    expect(isAllowedFfprobeFormat("hls,applehttp", "video")).toBe(false);
    expect(isAllowedFfprobeFormat("concat", "video")).toBe(false);
    expect(isAllowedFfprobeFormat("rtsp", "video")).toBe(false);
    expect(isAllowedFfprobeFormat("data", "audio")).toBe(false);
  });

  it("enforces CDN SSRF allowlist and multipart upload size caps", async () => {
    expect(
      isTrustedExternalCdnUrl("https://cdns-preview-a.dzcdn.net/stream/c.mp3", ["dzcdn.net"])
    ).toBe(true);
    expect(
      isTrustedExternalCdnUrl("http://cdns-preview-a.dzcdn.net/stream/c.mp3", ["dzcdn.net"])
    ).toBe(false);
    expect(
      isTrustedExternalCdnUrl("https://169.254.169.254/latest/meta-data/", ["169.254.169.254"])
    ).toBe(false);
    expect(
      isTrustedExternalCdnUrl("https://127.0.0.1/secret", ["127.0.0.1"])
    ).toBe(false);
    expect(
      isTrustedExternalCdnUrl("https://user:pass@cdns-preview.dzcdn.net/a.mp3", ["dzcdn.net"])
    ).toBe(false);
    expect(
      isTrustedExternalCdnUrl("https://evil-dzcdn.net/a.mp3", ["dzcdn.net"])
    ).toBe(false);

    expect(isSafeHttpOrRelativeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpOrRelativeUrl("//evil.example/x")).toBe(false);
    expect(isSafeHttpOrRelativeUrl("/api/media/../secret")).toBe(false);
    expect(isSafeHttpOrRelativeUrl("https://deezer.com/track/1")).toBe(true);

    // Multipart upload size cap enforcement
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(2048).fill(7)]), "clip.mp4");
    const req = new Request("http://127.0.0.1:3000/api/clips", {
      method: "POST",
      body: form,
    });

    await expect(
      parseMultipartToDisk(req, {
        totalBytes: 1024,
        maxFiles: 2,
        perField: { files: 512 },
      })
    ).rejects.toMatchObject({ status: 413 });
  });
});

describe("Security Regression: /api/dev/visual-config Hardening", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("locks POST /api/dev/visual-config in production (403) and marks GET non-writable", async () => {
    vi.stubEnv("NODE_ENV", "production");

    const getRes = await getVisualConfig();
    const getJson = (await getRes.json()) as { writable: boolean };
    expect(getJson.writable).toBe(false);
    expect(getRes.headers.get("cache-control")).toBe("no-store");

    const postRes = await postVisualConfig(
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(DEFAULT_VISUAL_CONFIG),
      })
    );
    expect(postRes.status).toBe(403);
    expect(postRes.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects non-localhost URL, Host, Origin, X-Forwarded-For, and X-Real-IP headers in development", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const nonLocalRequests = [
      new Request("http://192.168.1.50:3000/api/dev/visual-config", {
        method: "POST",
        body: JSON.stringify(DEFAULT_VISUAL_CONFIG),
      }),
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { host: "evil.example:3000" },
        body: JSON.stringify(DEFAULT_VISUAL_CONFIG),
      }),
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { origin: "https://evil.example" },
        body: JSON.stringify(DEFAULT_VISUAL_CONFIG),
      }),
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.10" },
        body: JSON.stringify(DEFAULT_VISUAL_CONFIG),
      }),
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { "x-real-ip": "10.0.0.42" },
        body: JSON.stringify(DEFAULT_VISUAL_CONFIG),
      }),
    ];

    for (const req of nonLocalRequests) {
      expect(isLocalhostVisualConfigRequest(req)).toBe(false);
      const res = await postVisualConfig(req);
      expect(res.status).toBe(403);
    }
  });

  it("rejects prototype pollution, strict-schema unknown keys, and oversized payloads", async () => {
    vi.stubEnv("NODE_ENV", "development");

    // Prototype pollution via raw JSON
    const pollutedRaw = `{"__proto__":{"polluted":true},"renderer":${JSON.stringify(
      DEFAULT_VISUAL_CONFIG.renderer
    )}}`;
    expect(hasForbiddenPrototypeKey(JSON.parse(pollutedRaw))).toBe(true);
    const protoRes = await postVisualConfig(
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: pollutedRaw,
      })
    );
    expect(protoRes.status).toBe(400);

    // mergeVisualConfig throws on forbidden prototype keys and never pollutes Object.prototype
    expect(() =>
      mergeVisualConfig(DEFAULT_VISUAL_CONFIG, {
        planets: {
          perPlanetOverrides: JSON.parse(
            '{"__proto__":{"scale":9},"constructor":{"scale":9}}'
          ),
        },
      })
    ).toThrow(/Forbidden prototype key/i);
    expect(({} as Record<string, unknown>).scale).toBeUndefined();

    // Strict Zod schema rejects unknown fields
    const withUnknownField = {
      ...DEFAULT_VISUAL_CONFIG,
      unexpectedProp: "boom",
    };
    expect(VisualConfigSchema.safeParse(withUnknownField).success).toBe(false);
    const strictRes = await postVisualConfig(
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(withUnknownField),
      })
    );
    expect(strictRes.status).toBe(400);

    // Oversized payload (> 64 KB) rejected with 413
    const hugeRes = await postVisualConfig(
      new Request("http://localhost:3000/api/dev/visual-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pad: "x".repeat(70 * 1024) }),
      })
    );
    expect(hugeRes.status).toBe(413);
  });
});

describe("Security Regression: War Room Clips & Supercut Access Control & CSRF", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks unauthenticated PATCH /api/clips/[id] and POST /api/supercut in production and rejects cross-origin CSRF", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WAR_ROOM_API_KEY", "test-war-room-secret-key-2027");

    const unauthPatch = await patchClip(
      new NextRequest("https://encorecut.example/api/clips/clip_show_01_coldplay-viva-la-vida", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ artist_approval: "approved" }),
      }),
      { params: Promise.resolve({ id: "clip_show_01_coldplay-viva-la-vida" }) }
    );
    expect(unauthPatch.status).toBe(401);

    const csrfPatch = await patchClip(
      new NextRequest("https://encorecut.example/api/clips/clip_show_01_coldplay-viva-la-vida", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          "x-war-room-key": "test-war-room-secret-key-2027",
        },
        body: JSON.stringify({ artist_approval: "approved" }),
      }),
      { params: Promise.resolve({ id: "clip_show_01_coldplay-viva-la-vida" }) }
    );
    expect(csrfPatch.status).toBe(403);

    const unauthSupercut = await postSupercut(
      new NextRequest("https://encorecut.example/api/supercut", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobIds: ["a", "b"] }),
      })
    );
    expect(unauthSupercut.status).toBe(401);

    const csrfSupercut = await postSupercut(
      new NextRequest("https://encorecut.example/api/supercut", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          "x-war-room-key": "test-war-room-secret-key-2027",
        },
        body: JSON.stringify({ jobIds: ["a", "b"] }),
      })
    );
    expect(csrfSupercut.status).toBe(403);
  });

  it("rejects prototype pollution and javascript: override URLs on POST /api/clips", async () => {
    const protoClip = await postClip(
      new NextRequest("http://127.0.0.1:3000/api/clips", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"seed_slot_id":"slot_01","__proto__":{"polluted":true}}',
      })
    );
    expect(protoClip.status).toBe(400);

    const badUrlClip = await postClip(
      new NextRequest("http://127.0.0.1:3000/api/clips", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          seed_slot_id: "slot_01",
          override_stream_url: "javascript:alert(1)",
        }),
      })
    );
    expect(badUrlClip.status).toBe(400);
  });
});
