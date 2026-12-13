import { NextResponse } from "next/server";

export type RateLimitBucket =
  | "auth:login"
  | "auth:login_handle"
  | "auth:register"
  | "social:post"
  | "social:comment"
  | "social:share"
  | "tracks:search"
  | "live:pov_start";

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export const RATE_LIMIT_CONFIG: Record<RateLimitBucket, RateLimitRule> = {
  "auth:login": { limit: 25, windowMs: 60_000 },
  "auth:login_handle": { limit: 15, windowMs: 60_000 },
  "auth:register": { limit: 20, windowMs: 60_000 },
  "social:post": { limit: 20, windowMs: 60_000 },
  "social:comment": { limit: 30, windowMs: 60_000 },
  "social:share": { limit: 60, windowMs: 60_000 },
  "tracks:search": { limit: 40, windowMs: 60_000 },
  "live:pov_start": { limit: 15, windowMs: 60_000 },
};

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 5_000;

const globalForRateLimit = globalThis as unknown as {
  __encorecutRateLimits?: Map<string, RateLimitEntry>;
};

function getStore(): Map<string, RateLimitEntry> {
  if (!globalForRateLimit.__encorecutRateLimits) {
    globalForRateLimit.__encorecutRateLimits = new Map();
  }
  return globalForRateLimit.__encorecutRateLimits;
}

function pruneStore(store: Map<string, RateLimitEntry>, now: number): void {
  if (store.size < MAX_TRACKED_KEYS) return;
  for (const [k, entry] of store.entries()) {
    if (entry.resetAt <= now) {
      store.delete(k);
    }
  }
  if (store.size >= MAX_TRACKED_KEYS) {
    const excess = store.size - Math.floor(MAX_TRACKED_KEYS * 0.8);
    let deleted = 0;
    for (const k of store.keys()) {
      store.delete(k);
      deleted++;
      if (deleted >= excess) break;
    }
  }
}

export function getClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  return "local";
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

export function checkRateLimit(
  bucket: RateLimitBucket,
  key: string,
  now = Date.now()
): RateLimitResult {
  const rule = RATE_LIMIT_CONFIG[bucket];
  const store = getStore();
  pruneStore(store, now);

  const compositeKey = `${bucket}:${key}`;
  const existing = store.get(compositeKey);

  if (!existing || existing.resetAt <= now) {
    const next: RateLimitEntry = { count: 1, resetAt: now + rule.windowMs };
    store.set(compositeKey, next);
    return {
      allowed: true,
      limit: rule.limit,
      remaining: Math.max(0, rule.limit - 1),
      retryAfterSec: Math.ceil(rule.windowMs / 1000),
    };
  }

  if (existing.count >= rule.limit) {
    return {
      allowed: false,
      limit: rule.limit,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    limit: rule.limit,
    remaining: Math.max(0, rule.limit - existing.count),
    retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

export function enforceRateLimit(
  req: Request,
  bucket: RateLimitBucket,
  subjectKey?: string
): NextResponse | null {
  const key = subjectKey ?? getClientIp(req);
  const result = checkRateLimit(bucket, key);
  if (result.allowed) return null;

  return NextResponse.json(
    { error: "Too many requests. Please wait a moment and try again." },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "Retry-After": String(result.retryAfterSec),
      },
    }
  );
}

export function resetRateLimits(): void {
  getStore().clear();
}
