import { NextRequest, NextResponse } from "next/server";
import {
  CredentialLoginBodySchema,
  DemoLoginBodySchema,
} from "@/lib/social/schema";
import { attachSessionCookie } from "@/lib/social/auth";
import { readSafeJsonObject } from "@/lib/social/http";
import {
  authenticateUser,
  loginDemoUser,
  SocialError,
} from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const rawBody = await readSafeJsonObject(req);

    let result;
    if (rawBody.demo === true) {
      const parsedDemo = DemoLoginBodySchema.safeParse(rawBody);
      if (!parsedDemo.success) {
        const firstIssue = parsedDemo.error.issues[0];
        return NextResponse.json(
          { error: firstIssue?.message || "Invalid demo login request." },
          { status: 400 }
        );
      }
      result = await loginDemoUser(parsedDemo.data.handle);
    } else {
      const parsedCreds = CredentialLoginBodySchema.safeParse(rawBody);
      if (!parsedCreds.success) {
        const firstIssue = parsedCreds.error.issues[0];
        return NextResponse.json(
          { error: firstIssue?.message || "Invalid login credentials." },
          { status: 400 }
        );
      }
      result = await authenticateUser({
        handle: parsedCreds.data.handle,
        password: parsedCreds.data.password,
      });
    }

    const res = NextResponse.json(
      {
        authenticated: true,
        user: result.user,
        likedPostIds: result.likedPostIds,
        bookmarkedPostIds: result.bookmarkedPostIds,
        followingUserIds: result.followingUserIds,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );

    attachSessionCookie(res, result.user, req);
    return res;
  } catch (err) {
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to sign in." }, { status: 500 });
  }
}
