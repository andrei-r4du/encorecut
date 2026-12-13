import { NextResponse, type NextRequest } from "next/server";
import { SocialError } from "@/lib/social/store";

export const DEFAULT_MAX_JSON_BYTES = 64 * 1024; // 64 KB

export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
} as const;

const DANGEROUS_OBJECT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function jsonNoStore(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

/**
 * Recursively detects own `__proto__`, `constructor`, or `prototype` keys
 * in parsed JSON values to prevent prototype pollution attacks.
 */
export function hasPrototypePollutionKey(value: unknown, depth = 0): boolean {
  if (depth > 20 || value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasPrototypePollutionKey(item, depth + 1));
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (DANGEROUS_OBJECT_KEYS.has(key)) {
      return true;
    }
    if (
      hasPrototypePollutionKey(
        (value as Record<string, unknown>)[key],
        depth + 1
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Parses JSON while stripping `__proto__`, `constructor`, and `prototype` keys
 * so untrusted or corrupted JSON files can never pollute object prototypes.
 */
export function safeJsonParse<T = unknown>(rawText: string): T {
  return JSON.parse(rawText, (key, val) => {
    if (DANGEROUS_OBJECT_KEYS.has(key)) {
      return undefined;
    }
    return val;
  }) as T;
}

export async function readSafeJsonObject(
  req: NextRequest | Request,
  maxBytes = DEFAULT_MAX_JSON_BYTES
): Promise<Record<string, unknown>> {
  const contentLength = req.headers.get("content-length");
  if (contentLength) {
    const parsedLen = Number(contentLength);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new SocialError("Request payload is too large.", 413);
    }
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    throw new SocialError("Invalid JSON request body.", 400);
  }

  if (Buffer.byteLength(rawText, "utf-8") > maxBytes) {
    throw new SocialError("Request payload is too large.", 413);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new SocialError("Invalid JSON request body.", 400);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SocialError("Request body must be a JSON object.", 400);
  }

  if (hasPrototypePollutionKey(parsed)) {
    throw new SocialError("Disallowed property name in request payload.", 400);
  }

  return parsed as Record<string, unknown>;
}

function getAllowedRequestHosts(req: Request): Set<string> {
  const hosts = new Set<string>();
  const addHost = (raw: string | null) => {
    if (!raw) return;
    const first = raw.split(",")[0]?.trim().toLowerCase();
    if (first) hosts.add(first);
  };

  addHost(req.headers.get("host"));
  addHost(req.headers.get("x-forwarded-host"));

  try {
    const urlHost = new URL(req.url).host.toLowerCase();
    if (urlHost) hosts.add(urlHost);
  } catch {
    // Ignore unparseable request URLs
  }

  return hosts;
}

/**
 * Validates Origin / Referer / Sec-Fetch-Site headers on state-mutating endpoints
 * to block cross-site CSRF requests while cleanly permitting same-origin browser
 * requests (localhost, LAN, production) and direct non-browser test invocations.
 */
export function checkSameOrigin(
  req: Request
): { ok: true } | { ok: false; status: 403; error: string } {
  const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return { ok: false, status: 403, error: "Cross-origin request blocked." };
  }

  const allowedHosts = getAllowedRequestHosts(req);
  const origin = req.headers.get("origin")?.trim();

  if (origin) {
    if (origin.toLowerCase() === "null") {
      return { ok: false, status: 403, error: "Cross-origin request blocked." };
    }
    try {
      const parsedOrigin = new URL(origin);
      if (
        parsedOrigin.protocol !== "http:" &&
        parsedOrigin.protocol !== "https:"
      ) {
        return {
          ok: false,
          status: 403,
          error: "Cross-origin request blocked.",
        };
      }
      if (!allowedHosts.has(parsedOrigin.host.toLowerCase())) {
        return {
          ok: false,
          status: 403,
          error: "Cross-origin request blocked.",
        };
      }
      return { ok: true };
    } catch {
      return { ok: false, status: 403, error: "Cross-origin request blocked." };
    }
  }

  const referer = req.headers.get("referer")?.trim();
  if (referer) {
    try {
      const parsedReferer = new URL(referer);
      if (
        parsedReferer.protocol !== "http:" &&
        parsedReferer.protocol !== "https:"
      ) {
        return {
          ok: false,
          status: 403,
          error: "Cross-origin request blocked.",
        };
      }
      if (!allowedHosts.has(parsedReferer.host.toLowerCase())) {
        return {
          ok: false,
          status: 403,
          error: "Cross-origin request blocked.",
        };
      }
    } catch {
      return { ok: false, status: 403, error: "Cross-origin request blocked." };
    }
  }

  return { ok: true };
}

export function assertSameOrigin(req: Request): void {
  const check = checkSameOrigin(req);
  if (!check.ok) {
    throw new SocialError(check.error, check.status);
  }
}
