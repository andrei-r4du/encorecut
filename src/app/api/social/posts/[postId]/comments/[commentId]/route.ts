import { NextRequest } from "next/server";
import { getSessionFromRequest } from "@/lib/social/auth";
import { assertSameOrigin, jsonNoStore } from "@/lib/social/http";
import { deletePostComment, SocialError } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ postId: string; commentId: string }> }
) {
  try {
    assertSameOrigin(req);

    const session = getSessionFromRequest(req);
    if (!session) {
      return jsonNoStore(
        { error: "Sign in required to delete a comment." },
        401
      );
    }

    const { postId, commentId } = await context.params;
    const result = await deletePostComment(postId, commentId, session.userId);
    return jsonNoStore(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to delete comment." }, 500);
  }
}
