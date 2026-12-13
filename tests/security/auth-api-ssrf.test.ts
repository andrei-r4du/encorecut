import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AuthConfigError,
  attachSessionCookie,
  authorizeWarRoomMutation,
  createSessionToken,
  ensureAuthSessionSecret,
  hashPassword,
  isDemoLoginEnabled,
  MAX_SESSION_TTL_SEC,
  resetCachedAuthSecretForTests,
  SESSION_COOKIE_NAME,
  verifyPassword,
  verifyPasswordAsync,
  verifySessionToken,
} from "@/lib/social/auth";
import {
  checkSameOrigin,
  hasPrototypePollutionKey,
  readSafeJsonObject,
  safeJsonParse,
} from "@/lib/social/http";
import {
  checkRateLimit,
  enforceRateLimit,
  RATE_LIMIT_CONFIG,
  resetRateLimits,
} from "@/lib/social/rate-limit";
import {
  buildInitialSocialSeed,
  DEMO_CREATOR_HANDLE,
  DEMO_CREATOR_PASSWORD,
} from "@/lib/social/seed-data";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { POST as postsRoute } from "@/app/api/social/posts/route";
import { POST as postCommentRoute } from "@/app/api/social/posts/[postId]/comments/route";
import { DELETE as deleteCommentByIdRoute } from "@/app/api/social/posts/[postId]/comments/[commentId]/route";
import { POST as likeRoute } from "@/app/api/social/posts/[postId]/like/route";
import { PATCH as patchArtistsRoute } from "@/app/api/artists/route";
import {
  GET as searchTracksRoute,
  sanitizeTrackSearchQuery,
} from "@/app/api/tracks/search/route";
import {
  DELETE as liveConcertsDelete,
  POST as liveConcertsPost,
} from "@/modules/live-concerts/app/api/live-concerts/[[...path]]/route";

function extractCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") || "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return match ? `${SESSION_COOKIE_NAME}=${match[1]}` : "";
}

function makeJsonReq(
  url: string,
  method: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {}
): NextRequest {
  const headers: Record<string, string> = { ...extraHeaders };
  if (body !== undefined && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  return new NextRequest(url, {
    method,
    headers,
    body:
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });
}

describe("Security Regression: Auth, Session Crypto & Seed Hygiene", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetCachedAuthSecretForTests();
    resetRateLimits();
  });

  it("fails closed in production when AUTH_SESSION_SECRET is missing, short, placeholder, or low-entropy", () => {
    vi.stubEnv("NODE_ENV", "production");

    vi.stubEnv("AUTH_SESSION_SECRET", "");
    expect(() => ensureAuthSessionSecret()).toThrow(AuthConfigError);

    vi.stubEnv("AUTH_SESSION_SECRET", "short-secret-123");
    expect(() => ensureAuthSessionSecret()).toThrow(AuthConfigError);

    vi.stubEnv("AUTH_SESSION_SECRET", "a".repeat(64));
    expect(() => ensureAuthSessionSecret()).toThrow(AuthConfigError);

    const strong = crypto.randomBytes(32).toString("hex");
    vi.stubEnv("AUTH_SESSION_SECRET", strong);
    expect(ensureAuthSessionSecret()).toBe(strong);
  });

  it("verifies scrypt passwords safely and rejects malformed hashes without throwing", async () => {
    const hash = hashPassword("concert-pass-99");
    expect(verifyPassword("concert-pass-99", hash)).toBe(true);
    expect(verifyPassword("wrong-pass", hash)).toBe(false);
    expect(await verifyPasswordAsync("concert-pass-99", hash)).toBe(true);
    expect(await verifyPasswordAsync("wrong-pass", hash)).toBe(false);
    expect(await verifyPasswordAsync("any", null)).toBe(false);
    expect(await verifyPasswordAsync("any", "bcrypt:$2b$10$invalid")).toBe(false);
    expect(await verifyPasswordAsync("any", "scrypt:not-hex:not-hex")).toBe(false);
  });

  it("rejects tampered, expired, future-iat, and over-TTL session tokens", () => {
    const secret = crypto.randomBytes(32).toString("hex");
    vi.stubEnv("AUTH_SESSION_SECRET", secret);

    const valid = createSessionToken({ userId: "usr_1", handle: "fan1" }, 3600);
    expect(verifySessionToken(valid)?.userId).toBe("usr_1");

    // Tampered signature
    const [payloadB64, sig] = valid.split(".");
    const flippedSig = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(verifySessionToken(`${payloadB64}.${flippedSig}`)).toBeNull();

    // Tampered payload
    const forgedPayload = Buffer.from(
      JSON.stringify({
        userId: "usr_admin",
        handle: "admin",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).toString("base64url");
    expect(verifySessionToken(`${forgedPayload}.${sig}`)).toBeNull();

    // Helper to sign custom payloads with the real secret
    const signCustom = (obj: Record<string, unknown>) => {
      const b64 = Buffer.from(JSON.stringify(obj), "utf-8").toString("base64url");
      const mac = crypto
        .createHmac("sha256", secret)
        .update(b64, "utf-8")
        .digest("base64url");
      return `${b64}.${mac}`;
    };

    const now = Math.floor(Date.now() / 1000);
    // Expired
    expect(
      verifySessionToken(
        signCustom({ userId: "u1", handle: "h1", iat: now - 200, exp: now - 10 })
      )
    ).toBeNull();
    // Future iat skew (> 60s)
    expect(
      verifySessionToken(
        signCustom({ userId: "u1", handle: "h1", iat: now + 600, exp: now + 3600 })
      )
    ).toBeNull();
    // Excessive TTL (> MAX_SESSION_TTL_SEC + 60)
    expect(
      verifySessionToken(
        signCustom({
          userId: "u1",
          handle: "h1",
          iat: now,
          exp: now + MAX_SESSION_TTL_SEC + 3600,
        })
      )
    ).toBeNull();
  });

  it("sets HttpOnly, SameSite=Lax, and Secure in production on session cookies", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SESSION_SECRET", crypto.randomBytes(32).toString("hex"));

    const res = NextResponse.json({ ok: true });
    attachSessionCookie(res, { id: "usr_1", handle: "fan1" });
    const setCookie = res.headers.get("set-cookie") || "";
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).toMatch(/Secure/i);
  });

  it("disables demo login in production and assigns unique unguessable passwords to non-demo seeded users", async () => {
    const seed = buildInitialSocialSeed();
    const demoUser = seed.users.find((u) => u.handle === DEMO_CREATOR_HANDLE);
    expect(demoUser?.isDemoAccount).toBe(true);
    expect(verifyPassword(DEMO_CREATOR_PASSWORD, demoUser!.passwordHash)).toBe(true);

    const nonDemoUsers = seed.users.filter((u) => !u.isDemoAccount);
    expect(nonDemoUsers.length).toBeGreaterThanOrEqual(4);
    for (const user of nonDemoUsers) {
      expect(verifyPassword(DEMO_CREATOR_PASSWORD, user.passwordHash)).toBe(false);
    }

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SESSION_SECRET", crypto.randomBytes(32).toString("hex"));
    expect(isDemoLoginEnabled()).toBe(false);

    const res = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", { demo: true })
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("Security Regression: Access Control, IDOR, CSRF & Rate Limiting", () => {
  let tempSocialDir: string;
  let prevSocialDir: string | undefined;

  beforeAll(() => {
    prevSocialDir = process.env.ENCORECUT_SOCIAL_DIR;
    tempSocialDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "encorecut-sec-auth-test-")
    );
    process.env.ENCORECUT_SOCIAL_DIR = tempSocialDir;
  });

  afterAll(() => {
    if (prevSocialDir === undefined) {
      delete process.env.ENCORECUT_SOCIAL_DIR;
    } else {
      process.env.ENCORECUT_SOCIAL_DIR = prevSocialDir;
    }
    fs.rmSync(tempSocialDir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetCachedAuthSecretForTests();
    resetRateLimits();
  });

  it("blocks cross-origin CSRF via Origin, Origin: null, Referer, and Sec-Fetch-Site", () => {
    expect(
      checkSameOrigin(
        new Request("http://127.0.0.1:3000/api/social/posts", {
          method: "POST",
          headers: { origin: "https://evil.example" },
        })
      ).ok
    ).toBe(false);

    expect(
      checkSameOrigin(
        new Request("http://127.0.0.1:3000/api/social/posts", {
          method: "POST",
          headers: { origin: "null" },
        })
      ).ok
    ).toBe(false);

    expect(
      checkSameOrigin(
        new Request("http://127.0.0.1:3000/api/social/posts", {
          method: "POST",
          headers: { referer: "https://evil.example/csrf.html" },
        })
      ).ok
    ).toBe(false);

    expect(
      checkSameOrigin(
        new Request("http://127.0.0.1:3000/api/social/posts", {
          method: "POST",
          headers: { "sec-fetch-site": "cross-site" },
        })
      ).ok
    ).toBe(false);

    expect(
      checkSameOrigin(
        new Request("http://127.0.0.1:3000/api/social/posts", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            origin: "http://127.0.0.1:3000",
            "sec-fetch-site": "same-origin",
          },
        })
      ).ok
    ).toBe(true);
  });

  it("enforces War Room operator credentials in production and when WAR_ROOM_API_KEY is set", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WAR_ROOM_API_KEY", "");
    const noKeyRes = authorizeWarRoomMutation(
      new Request("https://encorecut.example/api/artists", { method: "PATCH" })
    );
    expect(noKeyRes.ok).toBe(false);
    if (!noKeyRes.ok) expect(noKeyRes.status).toBe(401);

    vi.stubEnv("WAR_ROOM_API_KEY", "war-room-secret-key-2027-abcdef");
    expect(
      authorizeWarRoomMutation(
        new Request("https://encorecut.example/api/artists", {
          method: "PATCH",
          headers: { "x-war-room-key": "wrong-key" },
        })
      )
    ).toMatchObject({ ok: false, status: 403 });

    expect(
      authorizeWarRoomMutation(
        new Request("https://encorecut.example/api/artists", {
          method: "PATCH",
          headers: { "x-war-room-key": "war-room-secret-key-2027-abcdef" },
        })
      )
    ).toEqual({ ok: true });

    expect(
      authorizeWarRoomMutation(
        new Request("https://encorecut.example/api/artists", {
          method: "PATCH",
          headers: {
            authorization: "Bearer war-room-secret-key-2027-abcdef",
          },
        })
      )
    ).toEqual({ ok: true });

    // Route-level PATCH /api/artists blocks unauthenticated callers & cross-origin
    const patchUnauth = await patchArtistsRoute(
      makeJsonReq("https://encorecut.example/api/artists", "PATCH", {
        artist: "Coldplay",
        manual_review_required: true,
      })
    );
    expect(patchUnauth.status).toBe(401);
    expect(patchUnauth.headers.get("cache-control")).toBe("no-store");

    const patchCsrf = await patchArtistsRoute(
      makeJsonReq(
        "https://encorecut.example/api/artists",
        "PATCH",
        { artist: "Coldplay", manual_review_required: true },
        {
          origin: "https://attacker.example",
          "x-war-room-key": "war-room-secret-key-2027-abcdef",
        }
      )
    );
    expect(patchCsrf.status).toBe(403);
  });

  it("blocks unauthenticated likes, cross-user comment deletion (IDOR), and guest handle spoofing", async () => {
    // Unauthenticated like rejected
    const unauthLike = await likeRoute(
      makeJsonReq("http://127.0.0.1:3000/api/social/posts/post_seed_motans/like", "POST"),
      { params: Promise.resolve({ postId: "post_seed_motans" }) }
    );
    expect(unauthLike.status).toBe(401);
    expect(unauthLike.headers.get("cache-control")).toBe("no-store");

    // Register two distinct users
    const regA = await registerRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/register", "POST", {
        handle: "sec_user_alpha",
        displayName: "Alpha User",
        password: "alpha-password-123",
      })
    );
    expect(regA.status).toBe(201);
    const cookieA = extractCookie(regA);

    const regB = await registerRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/register", "POST", {
        handle: "sec_user_beta",
        displayName: "Beta User",
        password: "beta-password-123",
      })
    );
    expect(regB.status).toBe(201);
    const cookieB = extractCookie(regB);

    // /api/auth/me includes Cache-Control: no-store
    const meRes = await meRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/me", "GET", undefined, {
        cookie: cookieA,
      })
    );
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get("cache-control")).toBe("no-store");

    // User A posts a comment
    const createCmt = await postCommentRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts/post_seed_motans/comments",
        "POST",
        { text: "Alpha original comment" },
        { cookie: cookieA }
      ),
      { params: Promise.resolve({ postId: "post_seed_motans" }) }
    );
    expect(createCmt.status).toBe(201);
    const cmtJson = (await createCmt.json()) as { comment: { id: string } };

    // User B tries to delete User A's comment (IDOR) -> 403
    const idorDelete = await deleteCommentByIdRoute(
      makeJsonReq(
        `http://127.0.0.1:3000/api/social/posts/post_seed_motans/comments/${cmtJson.comment.id}`,
        "DELETE",
        undefined,
        { cookie: cookieB }
      ),
      {
        params: Promise.resolve({
          postId: "post_seed_motans",
          commentId: cmtJson.comment.id,
        }),
      }
    );
    expect(idorDelete.status).toBe(403);

    // Guest post spoofing registered handle -> 409
    const spoofPost = await postsRoute(
      makeJsonReq("http://127.0.0.1:3000/api/social/posts", "POST", {
        jobId: "clip_show_01_coldplay-viva-la-vida",
        caption: "Impersonated post",
        guestHandle: DEMO_CREATOR_HANDLE,
      })
    );
    expect(spoofPost.status).toBe(409);
  });

  it("enforces rate limits with 429, Retry-After, and Cache-Control: no-store", () => {
    const bucket = "auth:login_handle" as const;
    const limit = RATE_LIMIT_CONFIG[bucket].limit;
    for (let i = 0; i < limit; i++) {
      expect(checkRateLimit(bucket, "victim_handle").allowed).toBe(true);
    }
    const blocked = enforceRateLimit(
      new Request("http://127.0.0.1:3000/api/auth/login", { method: "POST" }),
      bucket,
      "victim_handle"
    );
    expect(blocked).not.toBeNull();
    expect(blocked!.status).toBe(429);
    expect(Number(blocked!.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(blocked!.headers.get("cache-control")).toBe("no-store");
  });
});

describe("Security Regression: SSRF, Query Sanitization & Prototype Pollution", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetRateLimits();
  });

  it("rejects URL/SSRF and script probes on /api/tracks/search", async () => {
    const maliciousQueries = [
      "http://169.254.169.254/latest/meta-data/",
      "https://evil.internal/admin",
      "file:///etc/passwd",
      "gopher://127.0.0.1:6379/_INFO",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
    ];

    for (const q of maliciousQueries) {
      expect(sanitizeTrackSearchQuery(q).ok).toBe(false);
      const res = await searchTracksRoute(
        new NextRequest(
          `http://127.0.0.1:3000/api/tracks/search?q=${encodeURIComponent(q)}`
        )
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    vi.stubEnv("ENCORECUT_OFFLINE", "1");
    const okRes = await searchTracksRoute(
      new NextRequest("http://127.0.0.1:3000/api/tracks/search?q=Coldplay")
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store");
  });

  it("blocks prototype pollution keys in JSON payloads and strips them in safeJsonParse", async () => {
    const rawPolluted = '{"name":"ok","__proto__":{"polluted":true}}';
    const rawNested = '{"a":{"constructor":{"prototype":{"pwned":1}}}}';

    expect(hasPrototypePollutionKey(JSON.parse(rawPolluted))).toBe(true);
    expect(hasPrototypePollutionKey(JSON.parse(rawNested))).toBe(true);

    const parsedSafe = safeJsonParse<Record<string, unknown>>(rawPolluted);
    expect(Object.prototype.hasOwnProperty.call(parsedSafe, "__proto__")).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    await expect(
      readSafeJsonObject(
        makeJsonReq("http://127.0.0.1:3000/api/artists", "PATCH", rawPolluted)
      )
    ).rejects.toThrow(/Disallowed property/i);

    await expect(
      readSafeJsonObject(
        makeJsonReq("http://127.0.0.1:3000/api/artists", "PATCH", rawNested)
      )
    ).rejects.toThrow(/Disallowed property/i);

    // Live concerts POV creation rejects __proto__ payload
    const povRes = await liveConcertsPost(
      makeJsonReq("http://127.0.0.1:3000/api/live-concerts/pov", "POST", rawPolluted),
      { params: Promise.resolve({ path: ["pov"] }) }
    );
    expect(povRes.status).toBe(400);
  });

  it("rejects non-JPEG frame uploads on Live Concerts POV endpoint with 415", async () => {
    const startRes = await liveConcertsPost(
      makeJsonReq("http://127.0.0.1:3000/api/live-concerts/pov", "POST", {
        concertTitle: "Security Test Concert",
        label: "Front Row",
      }),
      { params: Promise.resolve({ path: ["pov"] }) }
    );
    expect(startRes.status).toBe(201);
    const { povId, token } = (await startRes.json()) as {
      povId: string;
      token: string;
    };

    try {
      const htmlBody = new TextEncoder().encode(
        "<html><script>alert(1)</script></html>"
      );
      const frameRes = await liveConcertsPost(
        new NextRequest(
          `http://127.0.0.1:3000/api/live-concerts/pov/${povId}/frame`,
          {
            method: "POST",
            headers: {
              "content-type": "image/jpeg",
              "x-pov-token": token,
            },
            body: htmlBody,
          }
        ),
        { params: Promise.resolve({ path: ["pov", povId, "frame"] }) }
      );
      expect(frameRes.status).toBe(415);
    } finally {
      await liveConcertsDelete(
        new NextRequest(
          `http://127.0.0.1:3000/api/live-concerts/pov/${povId}`,
          {
            method: "DELETE",
            headers: { "x-pov-token": token },
          }
        ),
        { params: Promise.resolve({ path: ["pov", povId] }) }
      );
    }
  });
});
