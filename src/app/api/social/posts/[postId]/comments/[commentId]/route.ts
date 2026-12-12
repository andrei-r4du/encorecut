import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/social/auth";
import { deletePostComment, SocialError } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ postId: string; commentId: string }> }
) {
  try {
    const session = getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in required to delete a comment." },
        { status: 401 }
      );
    }

    const { postId, commentId } = await context.params;
    const result = await deletePostComment(postId, commentId, session.userId);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Failed to delete comment." },
      { status: 500 }
    );
  }
}
