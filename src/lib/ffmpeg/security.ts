import fs from "node:fs";
import path from "node:path";

/**
 * Restrict FFmpeg/FFprobe input protocols strictly to local filesystem & pipes.
 * Blocks SSRF and playlist-driven exfiltration via http(s), tcp, udp, rtsp,
 * concat, subfile, crypto, data, etc.
 */
export const FFMPEG_SAFE_PROTOCOL_WHITELIST = "file,pipe";

const ALLOWED_PROTOCOL_TOKENS = new Set(["file", "pipe"]);

export const ALLOWED_VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".m4v",
  ".mkv",
  ".avi",
  ".3gp",
]);

export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".wav",
  ".m4a",
  ".flac",
  ".ogg",
  ".aac",
]);

const FORBIDDEN_MIME_PREFIXES = [
  "text/",
  "image/svg",
  "application/javascript",
  "application/ecmascript",
  "application/xml",
  "application/xhtml",
  "application/x-mpegurl",
  "application/vnd.apple.mpegurl",
  "audio/mpegurl",
  "audio/x-mpegurl",
  "audio/x-scpls",
];

const ALLOWED_VIDEO_DEMUXERS = new Set([
  "mov",
  "mp4",
  "m4a",
  "3gp",
  "3g2",
  "mj2",
  "matroska",
  "webm",
  "avi",
  "ogg",
  "mpegts",
  "flv",
  "asf",
  "mpeg",
]);

const ALLOWED_AUDIO_DEMUXERS = new Set([
  "mp3",
  "wav",
  "mov",
  "mp4",
  "m4a",
  "3gp",
  "3g2",
  "mj2",
  "flac",
  "ogg",
  "aac",
  "matroska",
  "webm",
  "aiff",
]);

const FORBIDDEN_DEMUXERS = new Set([
  "hls",
  "applehttp",
  "concat",
  "tty",
  "sdp",
  "rtp",
  "rtsp",
  "data",
  "image2",
  "image2pipe",
  "m3u8",
  "pls",
  "bin",
  "rawvideo",
  "mpjpeg",
  "srt",
  "ass",
  "webvtt",
  "subviewer",
]);

// Matches dangerous FFmpeg URI/protocol prefixes, including comma-delimited option
// syntax before `:` such as `subfile,,start,0,,:file.mp4` (allowing Windows drive letters like C:\)
const FORBIDDEN_PROTOCOL_RE =
  /^(?:https?|ftps?|tcp|udp|tls|rtsp|rtmps?|mms[ht]?|hls\+|concat|subfile|crypto|data|gopher|sftp|smb|tee|cache|async|md5|file|pipe|fd|unix|srt|rist)(?:,[^:]*)?:/i;

// Generic URI scheme detector (excludes single-letter Windows drives like C:\ or C:/)
const GENERIC_URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.,=-]+:/;

function hasUnsafeProtocolPrefix(value: string): boolean {
  if (FORBIDDEN_PROTOCOL_RE.test(value) || GENERIC_URI_SCHEME_RE.test(value)) {
    return true;
  }
  // FFmpeg treats any `<prefix>:<rest>` where `:` appears before the first path separator
  // as a protocol specifier; only single-letter Windows drive prefixes (`C:\` or `C:/`) are allowed.
  const firstSep = value.search(/[\\/]/);
  const colonIdx = value.indexOf(":");
  if (colonIdx !== -1 && (firstSep === -1 || colonIdx < firstSep)) {
    const isWindowsDrive = colonIdx === 1 && /^[a-zA-Z]:[\\/]/.test(value);
    if (!isWindowsDrive) return true;
  }
  return false;
}

const PLAYLIST_OR_TEXT_SIGNATURES = [
  "#extm3u",
  "#ext-x-",
  "ffconcat",
  "[playlist]",
  "<!doctype",
  "<html",
  "<svg",
  "<?xml",
  "http://",
  "https://",
  "file://",
  "concat:",
];

/**
 * Validates that a local path passed to FFmpeg/FFprobe cannot inject CLI flags
 * (leading `-`), NUL/newline bytes, or non-local protocol URIs.
 */
export function assertSafeFfmpegPath(filePath: string): string {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error("Empty media file path.");
  }
  if (/[\0\r\n]/.test(filePath)) {
    throw new Error("Media file path contains forbidden control characters.");
  }
  const trimmed = filePath.trim();
  if (trimmed.startsWith("-")) {
    throw new Error("Media file path must not start with a flag prefix.");
  }
  if (hasUnsafeProtocolPrefix(trimmed)) {
    throw new Error("Media file path must be a local filesystem path, not a URI.");
  }
  const resolved = path.resolve(trimmed);
  if (resolved.startsWith("-")) {
    throw new Error("Resolved media file path must not start with a flag prefix.");
  }
  return resolved;
}

/**
 * Validates an FFmpeg argument array against NUL bytes, remote/dangerous input
 * protocols, option injection on `-i` inputs, and unsafe `-protocol_whitelist` values.
 */
export function assertSafeFfmpegArgs(args: string[]): void {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== "string") {
      throw new Error("FFmpeg argument must be a string.");
    }
    if (arg.includes("\0")) {
      throw new Error("FFmpeg argument contains a NUL byte.");
    }

    if (arg === "-protocol_whitelist") {
      const val = args[i + 1] ?? "";
      const tokens = val
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      if (
        tokens.length === 0 ||
        tokens.some((t) => !ALLOWED_PROTOCOL_TOKENS.has(t))
      ) {
        throw new Error(`Unsafe FFmpeg protocol_whitelist: "${val}"`);
      }
      continue;
    }

    if (arg === "-i") {
      const inputVal = args[i + 1];
      if (!inputVal || typeof inputVal !== "string") {
        throw new Error("Missing FFmpeg input argument after -i.");
      }
      // Allow internal synthetic lavfi generators (e.g. `-f lavfi -i aevalsrc=...`)
      const isLavfi =
        i >= 2 && args[i - 2] === "-f" && args[i - 1] === "lavfi";
      if (!isLavfi) {
        if (/[\0\r\n]/.test(inputVal)) {
          throw new Error("FFmpeg input contains forbidden control characters.");
        }
        if (inputVal.startsWith("-")) {
          throw new Error("FFmpeg input must not start with '-'.");
        }
        if (hasUnsafeProtocolPrefix(inputVal)) {
          throw new Error(
            `Forbidden protocol in FFmpeg input: "${inputVal.slice(0, 64)}"`
          );
        }
      }
    }
  }
}

/**
 * Validates `args` and ensures `-protocol_whitelist file,pipe` is applied before
 * every local file `-i` input so playlists or nested references cannot open network sockets.
 */
export function injectProtocolWhitelist(args: string[]): string[] {
  assertSafeFfmpegArgs(args);

  const out: string[] = [];
  let hasWhitelistForCurrentInput = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-protocol_whitelist") {
      hasWhitelistForCurrentInput = true;
      out.push(arg);
      continue;
    }

    if (arg === "-i") {
      const isLavfi =
        i >= 2 && args[i - 2] === "-f" && args[i - 1] === "lavfi";
      if (!isLavfi && !hasWhitelistForCurrentInput) {
        out.push("-protocol_whitelist", FFMPEG_SAFE_PROTOCOL_WHITELIST);
      }
      hasWhitelistForCurrentInput = false;
      out.push(arg);
      continue;
    }

    out.push(arg);
  }

  return out;
}

export type DetectedMagicKind =
  | "video"
  | "audio"
  | "isobmff"
  | "ogg"
  | "playlist_or_text"
  | "unknown";

/**
 * Inspects file header magic bytes to reject disguised playlists (.m3u8, ffconcat),
 * HTML/SVG/XML documents, and arbitrary non-media blobs before invoking FFprobe/FFmpeg.
 */
export function detectMediaMagicBytes(
  input: Buffer | string
): DetectedMagicKind {
  let header: Buffer;
  if (Buffer.isBuffer(input)) {
    header = input.subarray(0, 192);
  } else {
    let fd: number | null = null;
    try {
      fd = fs.openSync(input, "r");
      const buf = Buffer.alloc(192);
      const bytesRead = fs.readSync(fd, buf, 0, 192, 0);
      header = buf.subarray(0, bytesRead);
    } catch {
      return "unknown";
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  if (header.length < 4) return "unknown";

  // Check for text-based playlists / HTML / SVG / URI lists (strip optional UTF-8 BOM & leading whitespace)
  const headText = header
    .subarray(0, 96)
    .toString("latin1")
    .replace(/^\u00ef\u00bb\u00bf/, "")
    .trimStart()
    .toLowerCase();
  for (const sig of PLAYLIST_OR_TEXT_SIGNATURES) {
    if (headText.startsWith(sig) || headText.includes("#extm3u") || headText.includes("ffconcat")) {
      return "playlist_or_text";
    }
  }

  // ISO BMFF (MP4 / MOV / M4V / M4A / 3GP): box type at bytes 4..8
  if (header.length >= 8) {
    const box = header.subarray(4, 8).toString("ascii");
    if (
      box === "ftyp" ||
      box === "moov" ||
      box === "mdat" ||
      box === "wide" ||
      box === "free"
    ) {
      if (box === "ftyp" && header.length >= 12) {
        const majorBrand = header.subarray(8, 12).toString("ascii");
        if (majorBrand === "M4A " || majorBrand === "M4B ") {
          return "audio";
        }
      }
      return "isobmff";
    }
  }

  // EBML (WebM / Matroska)
  if (
    header[0] === 0x1a &&
    header[1] === 0x45 &&
    header[2] === 0xdf &&
    header[3] === 0xa3
  ) {
    return "video";
  }

  // RIFF (AVI video / WAV audio)
  if (
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46
  ) {
    const form = header.subarray(8, 12).toString("ascii");
    if (form === "AVI ") return "video";
    if (form === "WAVE") return "audio";
  }

  // FLV
  if (
    header[0] === 0x46 &&
    header[1] === 0x4c &&
    header[2] === 0x56 &&
    header[3] === 0x01
  ) {
    return "video";
  }

  // Ogg (container for both OGV video and OGG/Opus audio)
  if (
    header[0] === 0x4f &&
    header[1] === 0x67 &&
    header[2] === 0x67 &&
    header[3] === 0x53
  ) {
    return "ogg";
  }

  // FLAC
  if (
    header[0] === 0x66 &&
    header[1] === 0x4c &&
    header[2] === 0x61 &&
    header[3] === 0x43
  ) {
    return "audio";
  }

  // MP3 with ID3v2 header
  if (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
    return "audio";
  }

  // Raw MPEG audio frame sync (MP3 / ADTS AAC)
  if (header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
    return "audio";
  }

  // MPEG-PS
  if (
    header[0] === 0x00 &&
    header[1] === 0x00 &&
    header[2] === 0x01 &&
    header[3] === 0xba
  ) {
    return "video";
  }

  // MPEG-TS (188-byte packet sync byte 0x47)
  if (header[0] === 0x47 && (header.length < 189 || header[188] === 0x47)) {
    return "video";
  }

  // ASF / WMV
  if (
    header.length >= 8 &&
    header[0] === 0x30 &&
    header[1] === 0x26 &&
    header[2] === 0xb2 &&
    header[3] === 0x75 &&
    header[4] === 0x8e &&
    header[5] === 0x66 &&
    header[6] === 0xcf &&
    header[7] === 0x11
  ) {
    return "video";
  }

  return "unknown";
}

export function isForbiddenUploadMimeType(mimeType?: string): boolean {
  if (!mimeType) return false;
  const lower = mimeType.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (!lower) return false;
  return FORBIDDEN_MIME_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function validateUploadedMediaFile(
  filePath: string,
  kind: "video" | "audio",
  mimeType?: string
):
  | { ok: true; magic: DetectedMagicKind }
  | {
      ok: false;
      reason:
        | "forbidden_mime"
        | "playlist_rejected"
        | "audio_only"
        | "invalid_video"
        | "invalid_audio";
    } {
  if (isForbiddenUploadMimeType(mimeType)) {
    return { ok: false, reason: "forbidden_mime" };
  }

  const magic = detectMediaMagicBytes(filePath);
  if (magic === "playlist_or_text") {
    return { ok: false, reason: "playlist_rejected" };
  }

  if (kind === "video") {
    if (magic === "audio") {
      return { ok: false, reason: "audio_only" };
    }
    if (magic === "video" || magic === "isobmff" || magic === "ogg") {
      return { ok: true, magic };
    }
    return { ok: false, reason: "invalid_video" };
  }

  // kind === "audio"
  if (magic === "audio" || magic === "isobmff" || magic === "ogg") {
    return { ok: true, magic };
  }
  return { ok: false, reason: "invalid_audio" };
}

/**
 * Validates the `format.format_name` returned by FFprobe against an explicit
 * container allowlist while rejecting dangerous playlist/network demuxers.
 */
export function isAllowedFfprobeFormat(
  formatName: string | undefined | null,
  kind: "video" | "audio"
): boolean {
  if (!formatName || typeof formatName !== "string") return false;
  const tokens = formatName
    .toLowerCase()
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;
  if (tokens.some((t) => FORBIDDEN_DEMUXERS.has(t))) return false;
  const allowset =
    kind === "video" ? ALLOWED_VIDEO_DEMUXERS : ALLOWED_AUDIO_DEMUXERS;
  return tokens.some((t) => allowset.has(t));
}

/**
 * Validates an external URL stored in ClipJob metadata (album covers, stream links).
 * Rejects javascript:, data:, file:, vbscript:, embedded credentials, etc.
 */
export function isSafeHttpOrRelativeUrl(
  value: string | undefined | null
): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("/")) {
    // Disallow protocol-relative "//evil.com" and path traversal
    return !trimmed.startsWith("//") && !trimmed.includes("..") && !/[\0\r\n]/.test(trimmed);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (parsed.username || parsed.password) return false;
  return true;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "::" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  // IPv4 private / link-local / loopback ranges
  const ipv4 = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  // IPv6 ULA / link-local / mapped IPv4
  if (
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe80") ||
    lower.startsWith("::ffff:")
  ) {
    return true;
  }
  return false;
}

/**
 * Validates an outbound HTTPS URL for server-side media downloads against SSRF
 * (allowlisted CDN host suffixes, no credentials, standard port, no private IPs).
 */
export function isTrustedExternalCdnUrl(
  value: string | undefined | null,
  allowedHostSuffixes: readonly string[]
): value is string {
  if (!value || typeof value !== "string") return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(host)) return false;
  return allowedHostSuffixes.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}
