import { NextRequest, NextResponse } from "next/server";
import { clearSessionCookie, getSessionFromRequest } from "@/lib/social/auth";
import {
  getDemoAccountSummary,
  getUserProfileById,
} from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = getSessionFromRequest(req);
  const demoAccount = getDemoAccountSummary();

  const noStore = { headers: { "Cache-Control": "no-store" } };

  if (!session) {
    return NextResponse.json(
      {
        authenticated: false,
        user: null,
        likedPostIds: [],
        bookmarkedPostIds: [],
        followingUserIds: [],
        demoAccount,
      },
      noStore
    );
  }

  const profile = getUserProfileById(session.userId);
  if (!profile) {
    const res = NextResponse.json(
      {
        authenticated: false,
        user: null,
        likedPostIds: [],
        bookmarkedPostIds: [],
        followingUserIds: [],
        demoAccount,
      },
      noStore
    );
    clearSessionCookie(res, req);
    return res;
  }

  return NextResponse.json(
    {
      authenticated: true,
      user: profile.user,
      likedPostIds: profile.likedPostIds,
      bookmarkedPostIds: profile.bookmarkedPostIds,
      followingUserIds: profile.followingUserIds,
      demoAccount,
    },
    noStore
  );
}
