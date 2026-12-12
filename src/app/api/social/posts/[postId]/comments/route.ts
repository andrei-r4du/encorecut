import { NextRequest, NextResponse } from "next/server";
import { CreateCommentBodySchema } from "@/lib/social/schema";
import { getSessionFromRequest } from "@/lib/social/auth";
import { readSafeJsonObject } from "@/lib/social/http";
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
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Failed to fetch comments." },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    const session = getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in required to post a comment." },
        { status: 401 }
      );
    }

    const rawBody = await readSafeJsonObject(req);
    const parsed = CreateCommentBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return NextResponse.json(
        { error: firstIssue?.message || "Invalid comment text." },
        { status: 400 }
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
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Failed to post comment." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    const session = getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in required to delete a comment." },
        { status: 401 }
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
      return NextResponse.json(
        { error: "commentId is required." },
        { status: 400 }
      );
    }

    const { postId } = await context.params;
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
