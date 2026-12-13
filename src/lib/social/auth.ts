import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

export const SESSION_COOKIE_NAME = "encorecut_session";
export const SESSION_TTL_SEC = 60 * 60 * 24 * 14; // 14 days
export const MAX_SESSION_TTL_SEC = SESSION_TTL_SEC;
const MAX_CLOCK_SKEW_SEC = 60;

export interface SessionPayload {
  userId: string;
  handle: string;
  iat: number;
  exp: number;
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

const SCRYPT_KEYLEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const HEX_SALT_REGEX = /^[0-9a-f]{32,128}$/i;
const HEX_DERIVED_REGEX = new RegExp(`^[0-9a-f]{${SCRYPT_KEYLEN * 2}}$`, "i");
const BASE64URL_SIG_REGEX = /^[A-Za-z0-9_-]{43}$/;

const WEAK_SECRET_PATTERNS = new Set([
  "secret",
  "changeme",
  "default",
  "password",
  "dev-secret",
  "test-secret",
  "encorecut-secret",
  "0000000000000000",
  "1234567890123456",
]);

const globalForAuth = globalThis as unknown as {
  __encorecutEphemeralSessionSecret?: string;
};

function isStrongSecret(val: string, minLen: number): boolean {
  if (val.length < minLen) return false;
  const lower = val.toLowerCase();
  if (WEAK_SECRET_PATTERNS.has(lower)) return false;
  // Reject trivial single-character repeated strings (e.g. "aaaaaaaaaaaaaaaa...")
  if (new Set(val).size < 6) return false;
  return true;
}

function parseEnvValue(content: string, key: string): string | null {
  const regex = new RegExp(`^\\s*${key}\\s*=\\s*(.+)\\s*$`, "m");
  const match = content.match(regex);
  if (!match) return null;
  let val = match[1].trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1).trim();
  }
  return isStrongSecret(val, 16) ? val : null;
}

export function resetCachedAuthSecretForTests(): void {
  delete globalForAuth.__encorecutEphemeralSessionSecret;
}

/**
 * Demo passwordless login is enabled in dev/test, and disabled by default in
 * production unless explicitly opted in via ENCORECUT_ENABLE_DEMO_LOGIN=1.
 */
export function isDemoLoginEnabled(): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  return process.env.ENCORECUT_ENABLE_DEMO_LOGIN === "1";
}

/**
 * Resolves AUTH_SESSION_SECRET safely:
 * - Production (without explicit envFilePath): requires process.env.AUTH_SESSION_SECRET
 *   with >= 32 strong characters; fails closed with AuthConfigError if missing/weak and
 *   NEVER reads or mutates .env.local on disk.
 * - Explicit envFilePath (tests/tooling in non-prod): reads or atomically persists a
 *   256-bit hex secret to that explicit path without altering existing keys.
 * - Development / Test (no envFilePath, no env var): uses a cryptographically random
 *   256-bit ephemeral secret scoped to the process (stored on globalThis for HMR)
 *   without touching the workspace's .env.local.
 */
export function ensureAuthSessionSecret(envFilePath?: string): string {
  const isProd = process.env.NODE_ENV === "production";
  const minLen = isProd && !envFilePath ? 32 : 16;
  const fromEnv = process.env.AUTH_SESSION_SECRET?.trim();

  if (fromEnv && isStrongSecret(fromEnv, minLen)) {
    return fromEnv;
  }

  if (isProd && !envFilePath) {
    throw new AuthConfigError(
      "AUTH_SESSION_SECRET must be set to a strong secret (>= 32 chars) in production."
    );
  }

  if (envFilePath) {
    try {
      if (fs.existsSync(envFilePath)) {
        const existing = fs.readFileSync(envFilePath, "utf-8");
        const parsed = parseEnvValue(existing, "AUTH_SESSION_SECRET");
        if (parsed) {
          process.env.AUTH_SESSION_SECRET = parsed;
          return parsed;
        }

        const generated = crypto.randomBytes(32).toString("hex");
        const separator =
          existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
        const updated = `${existing}${separator}AUTH_SESSION_SECRET=${generated}\n`;
        const tmpPath = `${envFilePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
        fs.writeFileSync(tmpPath, updated, "utf-8");
        fs.renameSync(tmpPath, envFilePath);
        process.env.AUTH_SESSION_SECRET = generated;
        return generated;
      }

      const generated = crypto.randomBytes(32).toString("hex");
      fs.mkdirSync(path.dirname(envFilePath), { recursive: true });
      const tmpPath = `${envFilePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
      fs.writeFileSync(tmpPath, `AUTH_SESSION_SECRET=${generated}\n`, "utf-8");
      fs.renameSync(tmpPath, envFilePath);
      process.env.AUTH_SESSION_SECRET = generated;
      return generated;
    } catch {
      // Fall through to ephemeral process secret if explicit path is unwritable
    }
  }

  if (!globalForAuth.__encorecutEphemeralSessionSecret) {
    globalForAuth.__encorecutEphemeralSessionSecret = crypto
      .randomBytes(32)
      .toString("hex");
  }
  return globalForAuth.__encorecutEphemeralSessionSecret;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS)
    .toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS, (err, key) =>
      err ? reject(err) : resolve(key)
    );
  });
}

/**
 * Non-blocking variant for request handlers: scrypt (N=16384, ~16 MB, tens of ms) runs on
 * the libuv thread pool instead of freezing every other request (video streams, SSE).
 */
export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt);
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

// Verified against when the handle does not exist or hash is malformed, so timing never
// leaks which handles exist.
const DUMMY_SALT = "0".repeat(32);
const DUMMY_DERIVED_HEX = "0".repeat(SCRYPT_KEYLEN * 2);

function parseStoredScryptHash(
  storedHash: string | null | undefined
): { salt: string; expectedHex: string; valid: boolean } {
  if (!storedHash || typeof storedHash !== "string") {
    return { salt: DUMMY_SALT, expectedHex: DUMMY_DERIVED_HEX, valid: false };
  }
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return { salt: DUMMY_SALT, expectedHex: DUMMY_DERIVED_HEX, valid: false };
  }
  const [, salt, expectedHex] = parts;
  if (!HEX_SALT_REGEX.test(salt) || !HEX_DERIVED_REGEX.test(expectedHex)) {
    return { salt: DUMMY_SALT, expectedHex: DUMMY_DERIVED_HEX, valid: false };
  }
  return { salt, expectedHex, valid: true };
}

export async function verifyPasswordAsync(
  password: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  const { salt, expectedHex, valid } = parseStoredScryptHash(storedHash);
  try {
    const derived = await scryptAsync(password, salt);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    const match = crypto.timingSafeEqual(derived, expected);
    return match && valid;
  } catch {
    return false;
  }
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const { salt, expectedHex, valid } = parseStoredScryptHash(storedHash);
  if (!valid) return false;
  try {
    const derived = crypto.scryptSync(
      password,
      salt,
      SCRYPT_KEYLEN,
      SCRYPT_PARAMS
    );
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function signSegment(payloadB64: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(payloadB64, "utf-8")
    .digest("base64url");
}

export function createSessionToken(
  input: { userId: string; handle: string },
  ttlSec = SESSION_TTL_SEC
): string {
  const secret = ensureAuthSessionSecret();
  const nowSec = Math.floor(Date.now() / 1000);
  const boundedTtl = Number.isFinite(ttlSec)
    ? Math.min(MAX_SESSION_TTL_SEC, Math.floor(ttlSec))
    : SESSION_TTL_SEC;
  const payload: SessionPayload = {
    userId: input.userId,
    handle: input.handle,
    iat: nowSec,
    exp: nowSec + boundedTtl,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf-8").toString(
    "base64url"
  );
  const sig = signSegment(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined | null
): SessionPayload | null {
  if (!token || typeof token !== "string" || token.length > 2048) return null;
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (sig.includes(".") || !BASE64URL_SIG_REGEX.test(sig)) return null;

  let secret: string;
  try {
    secret = ensureAuthSessionSecret();
  } catch {
    return null;
  }
  const expectedSig = signSegment(payloadB64, secret);

  const sigBuf = Buffer.from(sig, "utf-8");
  const expectedBuf = Buffer.from(expectedSig, "utf-8");
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf-8")
    ) as Partial<SessionPayload>;
    if (
      typeof parsed.userId !== "string" ||
      !parsed.userId ||
      parsed.userId.length > 128 ||
      typeof parsed.handle !== "string" ||
      !parsed.handle ||
      parsed.handle.length > 64 ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      typeof parsed.iat !== "number" ||
      !Number.isFinite(parsed.iat)
    ) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) return null;
    if (parsed.iat > nowSec + MAX_CLOCK_SKEW_SEC) return null;
    if (parsed.exp - parsed.iat > MAX_SESSION_TTL_SEC + MAX_CLOCK_SKEW_SEC) {
      return null;
    }
    return {
      userId: parsed.userId,
      handle: parsed.handle,
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

function parseCookieHeader(
  cookieHeader: string | null,
  name: string
): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const k = pair.slice(0, eq).trim();
    if (k === name) {
      const rawVal = pair.slice(eq + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

export function getSessionFromRequest(req: NextRequest): SessionPayload | null {
  const fromCookies = req.cookies?.get(SESSION_COOKIE_NAME)?.value;
  const rawToken =
    fromCookies ??
    parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  return verifySessionToken(rawToken);
}

function isHttpsRequest(req?: NextRequest): boolean {
  if (!req) return false;
  const forwardedProto = req.headers.get("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.split(",")[0].trim().toLowerCase() === "https";
  }
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

function shouldUseSecureCookie(req?: NextRequest): boolean {
  if (isHttpsRequest(req)) return true;
  if (process.env.NODE_ENV === "production") {
    return process.env.ENCORECUT_ALLOW_INSECURE_LOCAL_COOKIES !== "1";
  }
  return false;
}

export function attachSessionCookie(
  res: NextResponse,
  user: { id: string; handle: string },
  req?: NextRequest
): string {
  const token = createSessionToken({ userId: user.id, handle: user.handle });
  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SEC,
    secure: shouldUseSecureCookie(req),
  });
  return token;
}

export function clearSessionCookie(res: NextResponse, req?: NextRequest): void {
  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    secure: shouldUseSecureCookie(req),
  });
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash("sha256").update(a, "utf-8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf-8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function extractWarRoomKey(req: Request): string | null {
  const headerKey = req.headers.get("x-war-room-key")?.trim();
  if (headerKey) return headerKey;
  const authHeader = req.headers.get("authorization")?.trim();
  if (authHeader && /^bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^bearer\s+/i, "").trim();
    if (token) return token;
  }
  return null;
}

/**
 * Authorizes privileged B2B War Room mutations (artist moderation toggles, clip
 * approve/reject/reprocess, supercut stitching, operator PII access).
 * - Whenever WAR_ROOM_API_KEY is configured, requires a timing-safe match via
 *   `x-war-room-key` or `Authorization: Bearer <key>`.
 * - In NODE_ENV === "production", fails closed when WAR_ROOM_API_KEY is unset or
 *   credentials are missing/invalid (never grants privilege from self-chosen social badges).
 * - In local dev/test without WAR_ROOM_API_KEY, allows local War Room workflows.
 */
export function authorizeWarRoomMutation(
  req: Request
): { ok: true } | { ok: false; status: 401 | 403; error: string } {
  const configuredKey = process.env.WAR_ROOM_API_KEY?.trim();
  const providedKey = extractWarRoomKey(req);

  if (configuredKey) {
    if (!providedKey) {
      return {
        ok: false,
        status: 401,
        error: "War Room operator credentials required.",
      };
    }
    if (!timingSafeStringEqual(providedKey, configuredKey)) {
      return {
        ok: false,
        status: 403,
        error: "Invalid War Room operator credentials.",
      };
    }
    return { ok: true };
  }

  if (process.env.NODE_ENV === "production") {
    return {
      ok: false,
      status: providedKey ? 403 : 401,
      error: "War Room operator credentials required in production.",
    };
  }

  return { ok: true };
}

export function isWarRoomOperator(req: Request): boolean {
  return authorizeWarRoomMutation(req).ok;
}
