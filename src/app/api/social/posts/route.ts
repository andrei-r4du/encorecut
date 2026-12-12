import { NextRequest, NextResponse } from "next/server";
import { CreatePostBodySchema } from "@/lib/social/schema";
import { getSessionFromRequest } from "@/lib/social/auth";
import { readSafeJsonObject } from "@/lib/social/http";
import {
  createSocialPost,
  getSocialFeed,
  SocialError,
} from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const cursor = searchParams.get("cursor");
  const focusPostId = searchParams.get("post")?.trim() || null;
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
  return NextResponse.json(result, {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await readSafeJsonObject(req);
    const parsed = CreatePostBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return NextResponse.json(
        { error: firstIssue?.message || "Invalid post payload." },
        { status: 400 }
      );
    }

    const session = getSessionFromRequest(req);
    const post = await createSocialPost(parsed.data, session?.userId ?? null);

    return NextResponse.json({ post }, { status: 201 });
  } catch (err) {
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Failed to publish social post." },
      { status: 500 }
    );
  }
}
