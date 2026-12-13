import { NextRequest } from "next/server";
import { assertSameOrigin, jsonNoStore } from "@/lib/social/http";
import { enforceRateLimit } from "@/lib/social/rate-limit";
import { incrementPostShare, SocialError } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    assertSameOrigin(req);

    const limited = enforceRateLimit(req, "social:share");
    if (limited) return limited;

    const { postId } = await context.params;
    const result = await incrementPostShare(postId);
    return jsonNoStore(result);
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to record share." }, 500);
  }
}
