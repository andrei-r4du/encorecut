import { NextRequest } from "next/server";
import { CreateCommentBodySchema } from "@/lib/social/schema";
import { getSessionFromRequest } from "@/lib/social/auth";
import {
  assertSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { enforceRateLimit } from "@/lib/social/rate-limit";
import {
  addPostComment,
  deletePostComment,
  listPostComments,
  SocialError,
} from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    const { postId } = await context.params;
    const session = getSessionFromRequest(req);
    const result = listPostComments(postId, session?.userId ?? null);
    return jsonNoStore(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to fetch comments." }, 500);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    assertSameOrigin(req);

    const limited = enforceRateLimit(req, "social:comment");
    if (limited) return limited;

    const session = getSessionFromRequest(req);
    if (!session) {
      return jsonNoStore(
        { error: "Sign in required to post a comment." },
        401
      );
    }

    const rawBody = await readSafeJsonObject(req);
    const parsed = CreateCommentBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return jsonNoStore(
        { error: firstIssue?.message || "Invalid comment text." },
        400
      );
    }

    const { postId } = await context.params;
    const result = await addPostComment(
      postId,
      session.userId,
      parsed.data.text,
      {
        parentCommentId: parsed.data.parentCommentId,
      }
    );
    return jsonNoStore(result, 201);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to post comment." }, 500);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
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

    const { searchParams } = new URL(req.url);
    let commentId = searchParams.get("commentId")?.trim() || "";
    if (!commentId) {
      try {
        const body = await readSafeJsonObject(req);
        commentId = String(body.commentId || "").trim();
      } catch {
        // No valid JSON body
      }
    }

    if (!commentId) {
      return jsonNoStore({ error: "commentId is required." }, 400);
    }

    const { postId } = await context.params;
    const result = await deletePostComment(postId, commentId, session.userId);
    return jsonNoStore(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to delete comment." }, 500);
  }
}
