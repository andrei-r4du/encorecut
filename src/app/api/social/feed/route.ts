import { NextRequest, NextResponse } from "next/server";
import { FeedTabSchema } from "@/lib/social/schema";
import { getSessionFromRequest } from "@/lib/social/auth";
import { getSocialFeed } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawTab = (searchParams.get("tab") || "foryou").trim().toLowerCase();
  const parsedTab = FeedTabSchema.safeParse(rawTab);
  const tab = parsedTab.success ? parsedTab.data : "foryou";

  const cursor = searchParams.get("cursor");
  const focusPostId = searchParams.get("post")?.trim() || null;
  const limitParam = searchParams.get("limit");
  const parsedLimit = limitParam ? Number(limitParam) : 10;
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(25, Math.floor(parsedLimit)))
    : 10;

  const session = getSessionFromRequest(req);
  const result = getSocialFeed({
    tab,
    cursor,
    limit,
    viewerUserId: session?.userId ?? null,
    focusPostId,
  });

  return NextResponse.json(result, {
    headers: { "Cache-Control": "no-store" },
  });
}
