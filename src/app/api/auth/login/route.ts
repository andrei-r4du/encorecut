import { NextRequest } from "next/server";
import {
  CredentialLoginBodySchema,
  DemoLoginBodySchema,
} from "@/lib/social/schema";
import { attachSessionCookie, AuthConfigError } from "@/lib/social/auth";
import {
  assertSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { enforceRateLimit } from "@/lib/social/rate-limit";
import {
  authenticateUser,
  loginDemoUser,
  SocialError,
} from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const ipLimited = enforceRateLimit(req, "auth:login");
    if (ipLimited) return ipLimited;

    const rawBody = await readSafeJsonObject(req);

    let result;
    if (rawBody.demo === true) {
      const parsedDemo = DemoLoginBodySchema.safeParse(rawBody);
      if (!parsedDemo.success) {
        const firstIssue = parsedDemo.error.issues[0];
        return jsonNoStore(
          { error: firstIssue?.message || "Invalid demo login request." },
          400
        );
      }
      result = await loginDemoUser(parsedDemo.data.handle);
    } else {
      const parsedCreds = CredentialLoginBodySchema.safeParse(rawBody);
      if (!parsedCreds.success) {
        const firstIssue = parsedCreds.error.issues[0];
        return jsonNoStore(
          { error: firstIssue?.message || "Invalid login credentials." },
          400
        );
      }

      const handleLimited = enforceRateLimit(
        req,
        "auth:login_handle",
        parsedCreds.data.handle
      );
      if (handleLimited) return handleLimited;

      result = await authenticateUser({
        handle: parsedCreds.data.handle,
        password: parsedCreds.data.password,
      });
    }

    const res = jsonNoStore(
      {
        authenticated: true,
        user: result.user,
        likedPostIds: result.likedPostIds,
        bookmarkedPostIds: result.bookmarkedPostIds,
        followingUserIds: result.followingUserIds,
      },
      200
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
    return jsonNoStore({ error: "Failed to sign in." }, 500);
  }
}
