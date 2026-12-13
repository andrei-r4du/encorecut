import { NextRequest } from "next/server";
import { clearSessionCookie, getSessionFromRequest } from "@/lib/social/auth";
import { jsonNoStore } from "@/lib/social/http";
import {
  getDemoAccountSummary,
  getUserProfileById,
} from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const session = getSessionFromRequest(req);
    const demoAccount = getDemoAccountSummary();

    if (!session) {
      return jsonNoStore({
        authenticated: false,
        user: null,
        likedPostIds: [],
        bookmarkedPostIds: [],
        followingUserIds: [],
        demoAccount,
      });
    }

    const profile = getUserProfileById(session.userId);
    if (!profile) {
      const res = jsonNoStore({
        authenticated: false,
        user: null,
        likedPostIds: [],
        bookmarkedPostIds: [],
        followingUserIds: [],
        demoAccount,
      });
      clearSessionCookie(res, req);
      return res;
    }

    return jsonNoStore({
      authenticated: true,
      user: profile.user,
      likedPostIds: profile.likedPostIds,
      bookmarkedPostIds: profile.bookmarkedPostIds,
      followingUserIds: profile.followingUserIds,
      demoAccount,
    });
  } catch {
    return jsonNoStore({ error: "Failed to load session." }, 500);
  }
}
