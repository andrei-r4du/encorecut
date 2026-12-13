import { NextRequest } from "next/server";
import { CreatePostBodySchema } from "@/lib/social/schema";
import { getSessionFromRequest } from "@/lib/social/auth";
import {
  assertSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { enforceRateLimit } from "@/lib/social/rate-limit";
import {
  createSocialPost,
  getSocialFeed,
  SocialError,
} from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const cursor = searchParams.get("cursor");
    const focusPostId = searchParams.get("post")?.trim().slice(0, 128) || null;
    const limitParam = searchParams.get("limit");
    const parsedLimit = limitParam ? Number(limitParam) : 10;
    const limit = Number.isFinite(parsedLimit)
      ? Math.max(1, Math.min(25, Math.floor(parsedLimit)))
      : 10;
    const session = getSessionFromRequest(req);
    const result = getSocialFeed({
      tab: "foryou",
      cursor,
      limit,
      viewerUserId: session?.userId ?? null,
      focusPostId,
    });
    return jsonNoStore(result);
  } catch {
    return jsonNoStore({ error: "Failed to load posts." }, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const limited = enforceRateLimit(req, "social:post");
    if (limited) return limited;

    const rawBody = await readSafeJsonObject(req);
    const parsed = CreatePostBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return jsonNoStore(
        { error: firstIssue?.message || "Invalid post payload." },
        400
      );
    }

    const session = getSessionFromRequest(req);
    const post = await createSocialPost(parsed.data, session?.userId ?? null);

    return jsonNoStore({ post }, 201);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to publish social post." }, 500);
  }
}
