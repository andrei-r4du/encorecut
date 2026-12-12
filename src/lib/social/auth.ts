import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

export const SESSION_COOKIE_NAME = "encorecut_session";
export const SESSION_TTL_SEC = 60 * 60 * 24 * 14; // 14 days

export interface SessionPayload {
  userId: string;
  handle: string;
  iat: number;
  exp: number;
}

const SCRYPT_KEYLEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

let cachedSecret: string | null = null;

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
  return val.length >= 16 ? val : null;
}

/**
 * Resolves AUTH_SESSION_SECRET from process.env or .env.local.
 * If missing, generates a cryptographically secure 256-bit hex secret and
 * appends it to .env.local (which is gitignored) without altering existing keys.
 */
export function ensureAuthSessionSecret(envFilePath?: string): string {
  const fromEnv = process.env.AUTH_SESSION_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) {
    cachedSecret = fromEnv;
    return fromEnv;
  }

  if (cachedSecret && !envFilePath) {
    return cachedSecret;
  }

  const targetEnvPath =
    envFilePath || path.join(process.cwd(), ".env.local");

  try {
    if (fs.existsSync(targetEnvPath)) {
      const existing = fs.readFileSync(targetEnvPath, "utf-8");
      const parsed = parseEnvValue(existing, "AUTH_SESSION_SECRET");
      if (parsed) {
        process.env.AUTH_SESSION_SECRET = parsed;
        cachedSecret = parsed;
        return parsed;
      }

      const generated = crypto.randomBytes(32).toString("hex");
      const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
      const updated = `${existing}${separator}AUTH_SESSION_SECRET=${generated}\n`;
      const tmpPath = `${targetEnvPath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
      fs.writeFileSync(tmpPath, updated, "utf-8");
      fs.renameSync(tmpPath, targetEnvPath);
      process.env.AUTH_SESSION_SECRET = generated;
      cachedSecret = generated;
      return generated;
    }

    const generated = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(targetEnvPath), { recursive: true });
    const tmpPath = `${targetEnvPath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, `AUTH_SESSION_SECRET=${generated}\n`, "utf-8");
    fs.renameSync(tmpPath, targetEnvPath);
    process.env.AUTH_SESSION_SECRET = generated;
    cachedSecret = generated;
    return generated;
  } catch {
    // Read-only filesystem fallback (still secure for current process lifetime)
    const fallback = crypto.randomBytes(32).toString("hex");
    process.env.AUTH_SESSION_SECRET = fallback;
    cachedSecret = fallback;
    return fallback;
  }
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

// Verified against when the handle does not exist, so a login for an unknown account
// costs the same scrypt work and the response time does not reveal which handles exist.
const DUMMY_HASH = `scrypt:${"0".repeat(32)}:${"0".repeat(SCRYPT_KEYLEN * 2)}`;

export async function verifyPasswordAsync(
  password: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  const target = storedHash ?? DUMMY_HASH;
  const parts = target.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = await scryptAsync(password, salt);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected) && storedHash != null;
  } catch {
    return false;
  }
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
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
  const payload: SessionPayload = {
    userId: input.userId,
    handle: input.handle,
    iat: nowSec,
    exp: nowSec + ttlSec,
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
  if (sig.includes(".")) return null;

  const secret = ensureAuthSessionSecret();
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
      typeof parsed.handle !== "string" ||
      !parsed.handle ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      typeof parsed.iat !== "number" ||
      !Number.isFinite(parsed.iat)
    ) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) return null;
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

function parseCookieHeader(cookieHeader: string | null, name: string): string | null {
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
    fromCookies ?? parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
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
    secure: isHttpsRequest(req),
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
    secure: isHttpsRequest(req),
  });
}
