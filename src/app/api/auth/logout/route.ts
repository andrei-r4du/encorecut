import { NextRequest } from "next/server";
import { clearSessionCookie } from "@/lib/social/auth";
import { assertSameOrigin, jsonNoStore } from "@/lib/social/http";
import { SocialError } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const res = jsonNoStore({ authenticated: false, ok: true }, 200);
    clearSessionCookie(res, req);
    return res;
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to sign out." }, 500);
  }
}
