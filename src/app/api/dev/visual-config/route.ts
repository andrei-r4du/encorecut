import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  DEFAULT_VISUAL_CONFIG,
  VisualConfigSchema,
  cloneVisualConfig,
  hasForbiddenPrototypeKey,
} from "@/lib/graphics-engine/visual-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CONFIG_PAYLOAD_BYTES = 64 * 1024; // 64 KB
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function configDir(): string {
  return path.resolve(process.cwd(), "src", "lib", "graphics-engine");
}

function configPath(): string {
  const dir = configDir();
  const target = path.resolve(dir, "visual-config.json");
  if (path.dirname(target) !== dir || path.basename(target) !== "visual-config.json") {
    throw new Error("Resolved visual-config.json path escaped expected directory.");
  }
  return target;
}

function extractHostnameFromHostHeader(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    return closeIdx > 0 ? trimmed.slice(0, closeIdx + 1) : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

export function isLocalhostVisualConfigRequest(request: Request): boolean {
  // 1. Check URL hostname
  try {
    const urlHost = new URL(request.url).hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(urlHost)) return false;
  } catch {
    return false;
  }

  // 2. Check Host header if present
  const hostHeader = request.headers.get("host");
  if (hostHeader !== null) {
    const host = extractHostnameFromHostHeader(hostHeader);
    if (!LOOPBACK_HOSTS.has(host)) return false;
  }

  // 3. Check Origin header if present (prevents cross-site CSRF from hitting local dev server)
  const originHeader = request.headers.get("origin");
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).hostname.toLowerCase();
      if (!LOOPBACK_HOSTS.has(originHost)) return false;
    } catch {
      return false;
    }
  }

  // 4. Reject proxied non-loopback requests
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const hops = xff
      .split(",")
      .map((ip) => ip.trim().toLowerCase())
      .filter(Boolean);
    if (hops.length === 0 || hops.some((ip) => !LOOPBACK_IPS.has(ip))) {
      return false;
    }
  }

  const xRealIp = request.headers.get("x-real-ip");
  if (xRealIp && !LOOPBACK_IPS.has(xRealIp.trim().toLowerCase())) {
    return false;
  }

  return true;
}

export async function GET() {
  let config = cloneVisualConfig(DEFAULT_VISUAL_CONFIG);
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    if (!hasForbiddenPrototypeKey(raw)) {
      const parsed = VisualConfigSchema.safeParse(raw);
      if (parsed.success) config = parsed.data;
    }
  } catch {
    // Missing or malformed file: fall back to bundled defaults.
  }
  return NextResponse.json(
    { ok: true, config, writable: process.env.NODE_ENV === "development" },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") {
    return NextResponse.json(
      { ok: false, error: "Saving visual-config.json is only allowed in development mode." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!isLocalhostVisualConfigRequest(request)) {
    return NextResponse.json(
      { ok: false, error: "Saving visual-config.json is restricted to localhost requests." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_CONFIG_PAYLOAD_BYTES) {
    return NextResponse.json(
      { ok: false, error: "Visual config payload exceeds the 64 KB limit." },
      { status: 413, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Request body could not be read." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_CONFIG_PAYLOAD_BYTES) {
    return NextResponse.json(
      { ok: false, error: "Visual config payload exceeds the 64 KB limit." },
      { status: 413, headers: { "Cache-Control": "no-store" } },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { ok: false, error: "Request body must be valid JSON." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (hasForbiddenPrototypeKey(body)) {
    return NextResponse.json(
      { ok: false, error: "Request contains forbidden prototype keys." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = VisualConfigSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Invalid visual config.", details: parsed.error.issues },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const target = configPath();
  // Refuse to write through a symlinked config file
  try {
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
      return NextResponse.json(
        { ok: false, error: "Refusing to write through a symbolic link." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
  } catch {
    // Proceed if file does not exist yet
  }

  const tmp = path.join(
    path.dirname(target),
    `.visual-config.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, JSON.stringify(parsed.data, null, 2) + "\n", {
      encoding: "utf8",
      flag: "wx",
    });
    fs.renameSync(tmp, target);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    return NextResponse.json(
      { ok: false, error: "Failed to write visual-config.json." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    { ok: true, config: parsed.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}
