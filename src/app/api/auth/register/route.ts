import { NextRequest, NextResponse } from "next/server";
import { RegisterBodySchema } from "@/lib/social/schema";
import { attachSessionCookie } from "@/lib/social/auth";
import { readSafeJsonObject } from "@/lib/social/http";
import { registerUser, SocialError } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const rawBody = await readSafeJsonObject(req);
    const parsed = RegisterBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return NextResponse.json(
        {
          error: firstIssue?.message || "Invalid registration details.",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const result = await registerUser(parsed.data);
    const res = NextResponse.json(
      {
        authenticated: true,
        user: result.user,
        likedPostIds: result.likedPostIds,
        bookmarkedPostIds: result.bookmarkedPostIds,
        followingUserIds: result.followingUserIds,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );

    attachSessionCookie(res, result.user, req);
    return res;
  } catch (err) {
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Failed to create account." },
      { status: 500 }
    );
  }
}
