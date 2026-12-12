import type { NextRequest } from "next/server";
import { SocialError } from "@/lib/social/store";

export const DEFAULT_MAX_JSON_BYTES = 64 * 1024; // 64 KB

export async function readSafeJsonObject(
  req: NextRequest,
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

  return parsed as Record<string, unknown>;
}
