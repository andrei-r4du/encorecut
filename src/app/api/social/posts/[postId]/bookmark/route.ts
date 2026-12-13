import { NextRequest } from "next/server";
import { getSessionFromRequest } from "@/lib/social/auth";
import { assertSameOrigin, jsonNoStore } from "@/lib/social/http";
import { SocialError, togglePostBookmark } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    assertSameOrigin(req);

    const session = getSessionFromRequest(req);
    if (!session) {
      return jsonNoStore({ error: "Sign in required to bookmark posts." }, 401);
    }

    const { postId } = await context.params;
    const result = await togglePostBookmark(postId, session.userId);
    return jsonNoStore(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to toggle bookmark." }, 500);
  }
}
