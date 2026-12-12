import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/social/auth";
import { SocialError, togglePostBookmark } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    const session = getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in required to bookmark posts." },
        { status: 401 }
      );
    }

    const { postId } = await context.params;
    const result = await togglePostBookmark(postId, session.userId);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Failed to toggle bookmark." },
      { status: 500 }
    );
  }
}
