import { NextRequest } from "next/server";
import { RegisterBodySchema } from "@/lib/social/schema";
import { attachSessionCookie, AuthConfigError } from "@/lib/social/auth";
import {
  assertSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { enforceRateLimit } from "@/lib/social/rate-limit";
import { registerUser, SocialError } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const limited = enforceRateLimit(req, "auth:register");
    if (limited) return limited;

    const rawBody = await readSafeJsonObject(req);
    const parsed = RegisterBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return jsonNoStore(
        {
          error: firstIssue?.message || "Invalid registration details.",
          issues: parsed.error.issues,
        },
        400
      );
    }

    const result = await registerUser(parsed.data);
    const res = jsonNoStore(
      {
        authenticated: true,
        user: result.user,
        likedPostIds: result.likedPostIds,
        bookmarkedPostIds: result.bookmarkedPostIds,
        followingUserIds: result.followingUserIds,
      },
      201
    );

    attachSessionCookie(res, result.user, req);
    return res;
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    if (err instanceof AuthConfigError) {
      return jsonNoStore(
        { error: "Authentication service is temporarily unavailable." },
        500
      );
    }
    return jsonNoStore({ error: "Failed to create account." }, 500);
  }
}
