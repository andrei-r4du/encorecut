/**
 * Shared client & server-component security sanitization helpers for EncoreCut.
 * Pure, dependency-free module so both React components and Vitest security
 * regression suites can import it directly.
 */

// Control characters (0x00–0x1F, 0x7F) that can obfuscate schemes or inject headers
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

// OWASP CSV / Spreadsheet Formula Injection trigger characters:
// =, +, -, @, TAB (\t), CR (\r), including after leading whitespace or control chars.
const CSV_FORMULA_PREFIX_RE = /^[\s\u0000-\u001f]*[=+\-@\t\r]/;

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{6,32}$/;

/**
 * Neutralizes spreadsheet formula injection (Excel / Calc / Google Sheets DDE)
 * and applies RFC 4180 CSV quoting.
 *
 * Cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` (including after leading
 * whitespace) are prefixed with a single quote `'` before RFC 4180 quoting.
 */
export function escapeCsvCell(value: unknown): string {
  let str = String(value ?? "");
  if (CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  if (
    str.includes(",") ||
    str.includes('"') ||
    str.includes("\n") ||
    str.includes("\r")
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Builds a complete RFC 4180 CSV string with formula-injection neutralization on
 * every header and cell.
 */
export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  const headerLine = headers.map(escapeCsvCell).join(",");
  const rowLines = rows.map((row) => row.map(escapeCsvCell).join(","));
  return [headerLine, ...rowLines].join("\n");
}

export interface ExternalUrlOptions {
  allowMailto?: boolean;
  allowSms?: boolean;
}

/**
 * Validates an external navigation URL for `<a href>` / `window.open`.
 * Strictly allows `http:` and `https:` (plus `mailto:` / `sms:` only when
 * explicitly opted in). Rejects `javascript:`, `data:`, `vbscript:`, `file:`,
 * `blob:`, protocol-relative `//`, and control characters.
 */
export function sanitizeExternalUrl(
  url: string | null | undefined,
  options: ExternalUrlOptions = {}
): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  if (trimmed.startsWith("//") || trimmed.startsWith("\\")) return null;

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === "https:" || protocol === "http:") {
      return parsed.href;
    }
    if (options.allowMailto && protocol === "mailto:") {
      return parsed.href;
    }
    if (options.allowSms && protocol === "sms:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export interface MediaUrlOptions {
  /** Allow `blob:` object URLs created for local file previews. Defaults to false. */
  allowBlob?: boolean;
  /** Allow external `http:`/`https:` media URLs (e.g. Deezer/YouTube CDN). Defaults to true. */
  allowExternalHttp?: boolean;
}

/**
 * Validates a media / asset URL (`<video src>`, `<audio src>`, `<img src>`,
 * local download `<a href>`).
 * Allows safe single-slash relative paths (`/api/media/...`, `/seed/...`),
 * optionally `blob:` for local previews, and `http:`/`https:` when enabled.
 * Strictly rejects `javascript:`, `data:`, `vbscript:`, `file:`, protocol-relative
 * `//evil.com`, `/\evil.com`, and control characters.
 */
export function sanitizeMediaUrl(
  url: string | null | undefined,
  options: MediaUrlOptions = {}
): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;

  // Safe relative same-origin path (reject protocol-relative `//` or `/\`)
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    return trimmed;
  }

  const allowBlob = options.allowBlob ?? false;
  const allowExternalHttp = options.allowExternalHttp ?? true;

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (allowBlob && protocol === "blob:") {
      return trimmed;
    }
    if (allowExternalHttp && (protocol === "https:" || protocol === "http:")) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Strictly validates a hex CSS color (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`).
 * Prevents CSS/HTML attribute injection from untrusted accent/avatar colors.
 */
export function sanitizeHexColor(
  color: string | null | undefined,
  fallback: string
): string {
  if (typeof color !== "string") return fallback;
  const trimmed = color.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

/**
 * Strictly validates lowercase slug query params (`universe`, `planet`, `moon`).
 */
export function sanitizeSlugParam(
  value: string | null | undefined,
  maxLength = 64
): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > maxLength) return null;
  return SLUG_RE.test(normalized) ? normalized : null;
}

/**
 * Strictly validates entity ID query params (`post`, `c`, `pov`, `stageQr`).
 */
export function sanitizeIdParam(
  value: string | null | undefined,
  maxLength = 80
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return SAFE_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Strictly validates a YouTube video ID before constructing an embed iframe URL.
 */
export function sanitizeYouTubeVideoId(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return YOUTUBE_VIDEO_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Redacts fan contact PII from ClipJob records before serializing them into
 * public SSR / RSC payloads unless the request is operator-authorized.
 * Preserves the locked top-level ClipJob contract unchanged.
 */
export function redactClipJobsForSsr<T extends { fan: { contact: string } }>(
  jobs: T[],
  canViewPii: boolean
): T[] {
  if (canViewPii) return jobs;
  return jobs.map((job) =>
    job.fan.contact
      ? {
          ...job,
          fan: {
            ...job.fan,
            contact: "[redacted]",
          },
        }
      : job
  );
}
