import { NextRequest } from "next/server";
import { getSessionFromRequest } from "@/lib/social/auth";
import { assertSameOrigin, jsonNoStore } from "@/lib/social/http";
import { SocialError, toggleFollowUser } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ userId: string }> }
) {
  try {
    assertSameOrigin(req);

    const session = getSessionFromRequest(req);
    if (!session) {
      return jsonNoStore(
        { error: "Sign in required to follow creators." },
        401
      );
    }

    const { userId } = await context.params;
    const result = await toggleFollowUser(userId, session.userId);
    return jsonNoStore(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to toggle follow." }, 500);
  }
}
