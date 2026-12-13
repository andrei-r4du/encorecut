import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  verifyPassword,
  verifySessionToken,
} from "@/lib/social/auth";
import { isTrustedPreviewUrl } from "@/lib/pipeline/audio-match";
import { resolveMediaFilePath } from "@/lib/media-paths";
import { listClipJobs } from "@/lib/store";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { GET as feedRoute } from "@/app/api/social/feed/route";
import { POST as postsRoute } from "@/app/api/social/posts/route";
import { POST as likeRoute } from "@/app/api/social/posts/[postId]/like/route";
import { POST as bookmarkRoute } from "@/app/api/social/posts/[postId]/bookmark/route";
import {
  DELETE as deleteCommentRoute,
  GET as getCommentsRoute,
  POST as postCommentRoute,
} from "@/app/api/social/posts/[postId]/comments/route";
import { DELETE as deleteCommentByIdRoute } from "@/app/api/social/posts/[postId]/comments/[commentId]/route";
import { POST as shareRoute } from "@/app/api/social/posts/[postId]/share/route";
import { POST as followRoute } from "@/app/api/social/users/[userId]/follow/route";
import { GET as searchTracksRoute } from "@/app/api/tracks/search/route";
import { POST as postClipsRoute } from "@/app/api/clips/route";
import {
  GET as getClipRoute,
  PATCH as patchClipRoute,
} from "@/app/api/clips/[id]/route";
import { POST as postSupercutRoute } from "@/app/api/supercut/route";
import { PATCH as patchArtistsRoute } from "@/app/api/artists/route";
import {
  DELETE as deleteLiveRoute,
  GET as getLiveRoute,
  POST as postLiveRoute,
} from "@/app/api/live-concerts/[[...path]]/route";

const ROOT = process.cwd();

function walkFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walkFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") || "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return match ? `${SESSION_COOKIE_NAME}=${match[1]}` : "";
}

function makeRawJsonReq(
  url: string,
  method: string,
  rawBody: string,
  cookie?: string
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (cookie) headers["cookie"] = cookie;
  return new NextRequest(url, { method, headers, body: rawBody });
}

describe("AGENTS.md Guardrail Regressions (Branding & <video> Framing)", () => {
  it("contains zero forbidden third-party festival branding across manifests, src/, data/, and docs", () => {
    const beachPleaseRe = /beach,?\s*please/i;
    const nibiruRe = /nibiru/i;
    // Documented legacy internal TS identifiers that are never rendered to users
    const allowedInternalNibiruIdentifiers =
      /\b(?:nibiruConversionRatePct|avgNibiruPassEur|nibiruCrossSoldPasses|nibiruPassRevenueEur|nibiru_arena|slot_inna_nibiru)\b/g;

    const filesToCheck: string[] = [
      path.join(ROOT, "public", "assets", "universes", "manifest.json"),
      path.join(ROOT, "data", "stage-timetable.json"),
      path.join(ROOT, "README.md"),
      path.join(ROOT, "custom-concert-clips", "README.txt"),
      path.join(ROOT, "supabase", "migrations", "001_encorecut.sql"),
      ...walkFiles(path.join(ROOT, "src"), new Set([".ts", ".tsx", ".css", ".json"])),
      ...walkFiles(path.join(ROOT, "data", "runtime", "social"), new Set([".json"])),
    ];

    const violations: string[] = [];
    for (const file of filesToCheck) {
      if (!fs.existsSync(file)) continue;
      const content = fs.readFileSync(file, "utf-8");
      const rel = path.relative(ROOT, file).replace(/\\/g, "/");

      if (beachPleaseRe.test(content)) {
        violations.push(`${rel}: contains forbidden "Beach, Please!" reference`);
      }

      const stripped = content.replace(allowedInternalNibiruIdentifiers, "");
      if (nibiruRe.test(stripped)) {
        violations.push(`${rel}: contains forbidden visible "NIBIRU" reference`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("enforces object-contain on #000000 in globals.css and every visible <video> JSX element", () => {
    const globalsCss = fs.readFileSync(
      path.join(ROOT, "src", "app", "globals.css"),
      "utf-8"
    );
    expect(globalsCss).toMatch(/video\s*\{[^}]*object-fit:\s*contain/i);
    expect(globalsCss).toMatch(/video\s*\{[^}]*background-color:\s*#000000/i);
    expect(globalsCss).toMatch(/video:fullscreen/);
    expect(globalsCss).toMatch(/video:-webkit-full-screen/);
    expect(globalsCss).toMatch(
      /video:fullscreen[\s\S]*?object-fit:\s*contain\s*!important[\s\S]*?background-color:\s*#000000\s*!important/
    );

    const tsxFiles = walkFiles(path.join(ROOT, "src"), new Set([".tsx"]));
    const violations: string[] = [];
    let inspectedVideos = 0;

    for (const file of tsxFiles) {
      const src = fs.readFileSync(file, "utf-8");
      const rel = path.relative(ROOT, file).replace(/\\/g, "/");

      // Match actual JSX <video ...> opening tags (skip comments like "two <video> elements")
      const lines = src.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
        if (!/<video(?:\s|>|$)/.test(line)) continue;

        // Collect tag until closing `/>` or standalone `>`
        let tagBlock = line;
        let j = i;
        while (
          j + 1 < lines.length &&
          !tagBlock.includes("/>") &&
          !/^\s*>\s*$/.test(lines[j])
        ) {
          j++;
          tagBlock += "\n" + lines[j];
          if (j - i > 45) break;
        }

        // Skip hidden audio-sync helper elements
        if (/className\s*=\s*["']hidden["']/.test(tagBlock)) continue;

        inspectedVideos++;
        if (/\bobject-cover\b/.test(tagBlock)) {
          violations.push(`${rel}:${i + 1}: <video> uses forbidden object-cover`);
        }
        if (!/\bobject-contain\b/.test(tagBlock)) {
          violations.push(`${rel}:${i + 1}: <video> missing object-contain`);
        }
        if (!/\bbg-black\b|bg-\[#000000\]/.test(tagBlock)) {
          violations.push(`${rel}:${i + 1}: <video> missing bg-black / #000000`);
        }
      }
    }

    expect(inspectedVideos).toBeGreaterThanOrEqual(8);
    expect(violations).toEqual([]);
  });

  it("ensures every local /api/media/ URL in seeded social posts and clip jobs resolves to a non-empty file", () => {
    const postsFile = path.join(ROOT, "data", "runtime", "social", "posts.json");
    const jobsFile = path.join(ROOT, "data", "runtime", "jobs.json");
    expect(fs.existsSync(postsFile)).toBe(true);
    expect(fs.existsSync(jobsFile)).toBe(true);

    const posts = JSON.parse(fs.readFileSync(postsFile, "utf-8")) as Array<{
      id: string;
      videoUrl?: string;
      rawVideoUrl?: string;
      studioPreviewUrl?: string;
    }>;
    const jobs = JSON.parse(fs.readFileSync(jobsFile, "utf-8")) as Array<{
      job_id: string;
      audio_match?: { studio_preview_url?: string };
      outputs?: { raw_video_url?: string; rendered_reel_url?: string };
    }>;

    const broken: string[] = [];
    const checkUrl = (owner: string, url?: string) => {
      if (!url || !url.startsWith("/api/media/")) return;
      const resolved = resolveMediaFilePath(url);
      if (!resolved || !fs.existsSync(resolved) || fs.statSync(resolved).size === 0) {
        broken.push(`${owner}: ${url}`);
      }
    };

    for (const p of posts) {
      checkUrl(`post:${p.id}:videoUrl`, p.videoUrl);
      checkUrl(`post:${p.id}:rawVideoUrl`, p.rawVideoUrl);
      checkUrl(`post:${p.id}:studioPreviewUrl`, p.studioPreviewUrl);
    }
    for (const j of jobs) {
      checkUrl(`job:${j.job_id}:raw`, j.outputs?.raw_video_url);
      checkUrl(`job:${j.job_id}:reel`, j.outputs?.rendered_reel_url);
      checkUrl(`job:${j.job_id}:preview`, j.audio_match?.studio_preview_url);
    }

    expect(posts.length).toBeGreaterThanOrEqual(4);
    expect(jobs.length).toBeGreaterThanOrEqual(11);
    expect(broken).toEqual([]);
  });
});

describe("Local scrypt Auth & Session Chaos Edge Cases", () => {
  let tempSocialDir: string;
  let prevSocialDir: string | undefined;

  beforeAll(() => {
    prevSocialDir = process.env.ENCORECUT_SOCIAL_DIR;
    tempSocialDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-chaos-auth-"));
    process.env.ENCORECUT_SOCIAL_DIR = tempSocialDir;
  });

  afterAll(() => {
    if (prevSocialDir === undefined) delete process.env.ENCORECUT_SOCIAL_DIR;
    else process.env.ENCORECUT_SOCIAL_DIR = prevSocialDir;
    fs.rmSync(tempSocialDir, { recursive: true, force: true });
  });

  it("rejects malformed, null, non-object, and oversized JSON bodies with 400/413 on auth endpoints", async () => {
    const badBodies: Array<[string, number[]]> = [
      ["{malformed", [400]],
      ["null", [400]],
      ["[]", [400]],
      ["42", [400]],
      ['"plain-string"', [400]],
      ["", [400]],
      [JSON.stringify({ handle: "chaos_user", pad: "x".repeat(70 * 1024) }), [413]],
    ];

    for (const [raw, expected] of badBodies) {
      const regRes = await registerRoute(
        makeRawJsonReq("http://127.0.0.1:3000/api/auth/register", "POST", raw)
      );
      expect(expected).toContain(regRes.status);

      const loginRes = await loginRoute(
        makeRawJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", raw)
      );
      expect(expected).toContain(loginRes.status);
    }
  });

  it("handles invalid credentials, wrong types, XSS fields, duplicate handles, tampered & expired cookies cleanly", async () => {
    // Wrong types & XSS rejected with 400
    const wrongTypeLogin = await loginRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/login",
        "POST",
        JSON.stringify({ handle: 12345, password: true })
      )
    );
    expect(wrongTypeLogin.status).toBe(400);

    const xssReg = await registerRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/register",
        "POST",
        JSON.stringify({
          handle: "xss_tester",
          displayName: "<script>alert(1)</script>",
          password: "safe-password-99",
        })
      )
    );
    expect(xssReg.status).toBe(400);

    // Valid register
    const regRes = await registerRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/register",
        "POST",
        JSON.stringify({
          handle: "@Chaos_Tester",
          displayName: "Chaos Tester",
          password: "strong-password-123",
        })
      )
    );
    expect(regRes.status).toBe(201);
    const cookie = extractSessionCookie(regRes);
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);

    // Duplicate handle case-insensitive -> 409
    const dupRes = await registerRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/register",
        "POST",
        JSON.stringify({
          handle: "CHAOS_TESTER",
          displayName: "Dup User",
          password: "another-password-123",
        })
      )
    );
    expect(dupRes.status).toBe(409);

    // Unknown user & wrong password -> 401
    const unknownLogin = await loginRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/login",
        "POST",
        JSON.stringify({ handle: "no_such_user_xyz", password: "password123" })
      )
    );
    expect(unknownLogin.status).toBe(401);

    const wrongPass = await loginRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/login",
        "POST",
        JSON.stringify({ handle: "chaos_tester", password: "wrong-password" })
      )
    );
    expect(wrongPass.status).toBe(401);

    // Malformed password hash verification returns false safely (never throws)
    expect(verifyPassword("anything", "not-a-scrypt-hash")).toBe(false);
    expect(verifyPassword("anything", "scrypt:bad:format:extra")).toBe(false);

    // Expired token rejected cleanly
    const expired = createSessionToken({ userId: "usr_exp", handle: "expired" }, -10);
    expect(verifySessionToken(expired)).toBeNull();
    expect(verifySessionToken("")).toBeNull();
    expect(verifySessionToken("a.b.c")).toBeNull();

    // Tampered cookie -> /api/auth/me returns 200 authenticated:false; protected mutation returns 401
    const tamperedCookie = `${cookie.slice(0, -4)}ZZZZ`;
    const tamperedMe = await meRoute(
      new NextRequest("http://127.0.0.1:3000/api/auth/me", {
        headers: { cookie: tamperedCookie },
      })
    );
    expect(tamperedMe.status).toBe(200);
    expect((await tamperedMe.json()).authenticated).toBe(false);

    const tamperedLike = await likeRoute(
      new NextRequest("http://127.0.0.1:3000/api/social/posts/post_seed_motans/like", {
        method: "POST",
        headers: { cookie: tamperedCookie },
      }),
      { params: Promise.resolve({ postId: "post_seed_motans" }) }
    );
    expect(tamperedLike.status).toBe(401);

    // Logout clears cookie with Max-Age=0
    const logoutRes = await logoutRoute(
      new NextRequest("http://127.0.0.1:3000/api/auth/logout", {
        method: "POST",
        headers: { cookie },
      })
    );
    expect(logoutRes.status).toBe(200);
    expect((logoutRes.headers.get("set-cookie") || "").toLowerCase()).toContain("max-age=0");
  });
});

describe("Social Feed Chaos: Unauth 401s, Invalid IDs 404, Concurrent Follows & Bad Queries", () => {
  let tempSocialDir: string;
  let prevSocialDir: string | undefined;

  beforeAll(() => {
    prevSocialDir = process.env.ENCORECUT_SOCIAL_DIR;
    tempSocialDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-chaos-social-"));
    process.env.ENCORECUT_SOCIAL_DIR = tempSocialDir;
  });

  afterAll(() => {
    if (prevSocialDir === undefined) delete process.env.ENCORECUT_SOCIAL_DIR;
    else process.env.ENCORECUT_SOCIAL_DIR = prevSocialDir;
    fs.rmSync(tempSocialDir, { recursive: true, force: true });
  });

  it("returns 401 on all unauthenticated social mutations (never 500)", async () => {
    const postId = "post_seed_motans";
    const checks = [
      likeRoute(
        new NextRequest(`http://127.0.0.1:3000/api/social/posts/${postId}/like`, { method: "POST" }),
        { params: Promise.resolve({ postId }) }
      ),
      bookmarkRoute(
        new NextRequest(`http://127.0.0.1:3000/api/social/posts/${postId}/bookmark`, { method: "POST" }),
        { params: Promise.resolve({ postId }) }
      ),
      postCommentRoute(
        makeRawJsonReq(
          `http://127.0.0.1:3000/api/social/posts/${postId}/comments`,
          "POST",
          JSON.stringify({ text: "unauth comment" })
        ),
        { params: Promise.resolve({ postId }) }
      ),
      deleteCommentRoute(
        new NextRequest(
          `http://127.0.0.1:3000/api/social/posts/${postId}/comments?commentId=cmt_seed_1`,
          { method: "DELETE" }
        ),
        { params: Promise.resolve({ postId }) }
      ),
      deleteCommentByIdRoute(
        new NextRequest(
          `http://127.0.0.1:3000/api/social/posts/${postId}/comments/cmt_seed_1`,
          { method: "DELETE" }
        ),
        { params: Promise.resolve({ postId, commentId: "cmt_seed_1" }) }
      ),
      followRoute(
        new NextRequest("http://127.0.0.1:3000/api/social/users/usr_demo_alex/follow", {
          method: "POST",
        }),
        { params: Promise.resolve({ userId: "usr_demo_alex" }) }
      ),
    ];

    const responses = await Promise.all(checks);
    for (const res of responses) {
      expect(res.status).toBe(401);
    }
  });

  it("returns 404 on nonexistent postId/userId/commentId, validates comments, and serializes concurrent follow toggles", async () => {
    // Create two fresh accounts
    const u1Reg = await registerRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/register",
        "POST",
        JSON.stringify({
          handle: "follower_one",
          displayName: "Follower One",
          password: "password-one-123",
        })
      )
    );
    const u1Cookie = extractSessionCookie(u1Reg);

    const u2Reg = await registerRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/auth/register",
        "POST",
        JSON.stringify({
          handle: "creator_two",
          displayName: "Creator Two",
          password: "password-two-123",
        })
      )
    );
    const u2User = (await u2Reg.json()).user as { id: string };

    // 404 checks on nonexistent IDs
    const missingPostId = "post_does_not_exist_999";
    expect(
      (
        await likeRoute(
          new NextRequest(`http://127.0.0.1:3000/api/social/posts/${missingPostId}/like`, {
            method: "POST",
            headers: { cookie: u1Cookie },
          }),
          { params: Promise.resolve({ postId: missingPostId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await bookmarkRoute(
          new NextRequest(`http://127.0.0.1:3000/api/social/posts/${missingPostId}/bookmark`, {
            method: "POST",
            headers: { cookie: u1Cookie },
          }),
          { params: Promise.resolve({ postId: missingPostId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await getCommentsRoute(
          new NextRequest(`http://127.0.0.1:3000/api/social/posts/${missingPostId}/comments`),
          { params: Promise.resolve({ postId: missingPostId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await postCommentRoute(
          makeRawJsonReq(
            `http://127.0.0.1:3000/api/social/posts/${missingPostId}/comments`,
            "POST",
            JSON.stringify({ text: "comment on missing post" }),
            u1Cookie
          ),
          { params: Promise.resolve({ postId: missingPostId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await shareRoute(
          new NextRequest(`http://127.0.0.1:3000/api/social/posts/${missingPostId}/share`, {
            method: "POST",
          }),
          { params: Promise.resolve({ postId: missingPostId }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await followRoute(
          new NextRequest("http://127.0.0.1:3000/api/social/users/usr_ghost_999/follow", {
            method: "POST",
            headers: { cookie: u1Cookie },
          }),
          { params: Promise.resolve({ userId: "usr_ghost_999" }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await deleteCommentByIdRoute(
          new NextRequest(
            "http://127.0.0.1:3000/api/social/posts/post_seed_motans/comments/cmt_missing_999",
            { method: "DELETE", headers: { cookie: u1Cookie } }
          ),
          { params: Promise.resolve({ postId: "post_seed_motans", commentId: "cmt_missing_999" }) }
        )
      ).status
    ).toBe(404);

    // Comment validation edge cases
    const badComments = [
      "{bad-json",
      "null",
      JSON.stringify({ text: "    " }),
      JSON.stringify({ text: "a".repeat(300) }),
      JSON.stringify({ text: "<script>alert(1)</script>" }),
    ];
    for (const raw of badComments) {
      const r = await postCommentRoute(
        makeRawJsonReq(
          "http://127.0.0.1:3000/api/social/posts/post_seed_motans/comments",
          "POST",
          raw,
          u1Cookie
        ),
        { params: Promise.resolve({ postId: "post_seed_motans" }) }
      );
      expect(r.status).toBe(400);
    }

    // DELETE comment with no commentId -> 400
    const missingCommentIdDel = await deleteCommentRoute(
      new NextRequest("http://127.0.0.1:3000/api/social/posts/post_seed_motans/comments", {
        method: "DELETE",
        headers: { cookie: u1Cookie },
      }),
      { params: Promise.resolve({ postId: "post_seed_motans" }) }
    );
    expect(missingCommentIdDel.status).toBe(400);

    // Rapid concurrent follow toggles (5 concurrent toggles = odd -> final following === true, count === 1)
    const burstOdd = await Promise.all(
      Array.from({ length: 5 }, () =>
        followRoute(
          new NextRequest(`http://127.0.0.1:3000/api/social/users/${u2User.id}/follow`, {
            method: "POST",
            headers: { cookie: u1Cookie },
          }),
          { params: Promise.resolve({ userId: u2User.id }) }
        )
      )
    );
    for (const res of burstOdd) {
      expect(res.status).toBe(200);
    }

    const meAfterOdd = await (
      await meRoute(
        new NextRequest("http://127.0.0.1:3000/api/auth/me", {
          headers: { cookie: u1Cookie },
        })
      )
    ).json();
    expect(meAfterOdd.followingUserIds.filter((id: string) => id === u2User.id)).toHaveLength(1);

    // 4 concurrent toggles = even -> remains following === true with zero duplicate entries
    const burstEven = await Promise.all(
      Array.from({ length: 4 }, () =>
        followRoute(
          new NextRequest(`http://127.0.0.1:3000/api/social/users/${u2User.id}/follow`, {
            method: "POST",
            headers: { cookie: u1Cookie },
          }),
          { params: Promise.resolve({ userId: u2User.id }) }
        )
      )
    );
    for (const res of burstEven) {
      expect(res.status).toBe(200);
    }
    const meAfterEven = await (
      await meRoute(
        new NextRequest("http://127.0.0.1:3000/api/auth/me", {
          headers: { cookie: u1Cookie },
        })
      )
    ).json();
    expect(meAfterEven.followingUserIds.filter((id: string) => id === u2User.id)).toHaveLength(1);

    // Bad query params on feed & track search -> clean 200, clamped limits, never 500
    const badFeedUrls = [
      "http://127.0.0.1:3000/api/social/feed?cursor=garbage&limit=9999",
      "http://127.0.0.1:3000/api/social/feed?tab=nonexistent&cursor=bnVsbA&limit=-50&post=ghost_id",
      "http://127.0.0.1:3000/api/social/feed?limit=NaN",
    ];
    for (const url of badFeedUrls) {
      const res = await feedRoute(new NextRequest(url));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(Array.isArray(data.posts)).toBe(true);
      expect(data.posts.length).toBeLessThanOrEqual(25);
    }

    const prevOffline = process.env.ENCORECUT_OFFLINE;
    process.env.ENCORECUT_OFFLINE = "1";
    try {
      for (const url of [
        "http://127.0.0.1:3000/api/tracks/search?q=",
        "http://127.0.0.1:3000/api/tracks/search?q=&limit=-50",
        "http://127.0.0.1:3000/api/tracks/search?q=motans&limit=9999",
        "http://127.0.0.1:3000/api/tracks/search?q=motans&limit=NaN",
      ]) {
        const res = await searchTracksRoute(new NextRequest(url));
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(Array.isArray(data.tracks)).toBe(true);
        expect(data.tracks.length).toBeLessThanOrEqual(12);
      }
    } finally {
      if (prevOffline === undefined) delete process.env.ENCORECUT_OFFLINE;
      else process.env.ENCORECUT_OFFLINE = prevOffline;
    }

    // Bad post creation with nonexistent jobId -> 404
    const badPostJob = await postsRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        JSON.stringify({ jobId: "clip_does_not_exist_999", caption: "orphan" }),
        u1Cookie
      )
    );
    expect(badPostJob.status).toBe(404);
  });
});

describe("Clips, Supercut, Artists, Preview Guard & Live Concerts Bad-Input Resilience", () => {
  it("rejects malformed/null/non-object JSON and invalid field types with 400 (never 500)", async () => {
    const existingJobs = await listClipJobs();
    expect(existingJobs.length).toBeGreaterThan(0);
    const clipId = existingJobs[0].job_id;

    for (const raw of ["{bad", "null", "[]", "42", ""]) {
      expect(
        (await postClipsRoute(makeRawJsonReq("http://127.0.0.1:3000/api/clips", "POST", raw))).status
      ).toBe(400);

      expect(
        (
          await patchClipRoute(
            makeRawJsonReq(`http://127.0.0.1:3000/api/clips/${clipId}`, "PATCH", raw),
            { params: Promise.resolve({ id: clipId }) }
          )
        ).status
      ).toBe(400);

      expect(
        (await postSupercutRoute(makeRawJsonReq("http://127.0.0.1:3000/api/supercut", "POST", raw)))
          .status
      ).toBe(400);

      expect(
        (await patchArtistsRoute(makeRawJsonReq("http://127.0.0.1:3000/api/artists", "PATCH", raw)))
          .status
      ).toBe(400);

      expect(
        (
          await postLiveRoute(
            makeRawJsonReq("http://127.0.0.1:3000/api/live-concerts/pov", "POST", raw),
            { params: Promise.resolve({ path: ["pov"] }) }
          )
        ).status
      ).toBe(400);
    }

    // Non-string fields must return 400 (not 500 TypeError on .trim())
    const numericClipFields = await postClipsRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/clips",
        "POST",
        JSON.stringify({
          ugc_consent: true,
          channel: "whatsapp",
          sample_slot_id: 12345,
          override_artist: 999,
        })
      )
    );
    expect(numericClipFields.status).toBe(400);

    const numericPatchFields = await patchClipRoute(
      makeRawJsonReq(
        `http://127.0.0.1:3000/api/clips/${clipId}`,
        "PATCH",
        JSON.stringify({
          action: "reprocess",
          override_artist: 12345,
        })
      ),
      { params: Promise.resolve({ id: clipId }) }
    );
    expect(numericPatchFields.status).toBe(400);

    // publish_to_feed with disallowed HTML caption must fail fast with 400 (never 500)
    const xssPublishClip = await postClipsRoute(
      makeRawJsonReq(
        "http://127.0.0.1:3000/api/clips",
        "POST",
        JSON.stringify({
          ugc_consent: true,
          channel: "whatsapp",
          sample_slot_id: "slot_the_motans_main",
          publish_to_feed: true,
          caption: "<script>alert(1)</script>",
        })
      )
    );
    expect(xssPublishClip.status).toBe(400);

    // Missing UGC consent, invalid channel, and oversized Content-Length
    expect(
      (
        await postClipsRoute(
          makeRawJsonReq(
            "http://127.0.0.1:3000/api/clips",
            "POST",
            JSON.stringify({ ugc_consent: false, channel: "whatsapp" })
          )
        )
      ).status
    ).toBe(400);

    expect(
      (
        await postClipsRoute(
          makeRawJsonReq(
            "http://127.0.0.1:3000/api/clips",
            "POST",
            JSON.stringify({ ugc_consent: true, channel: "carrier_pigeon" })
          )
        )
      ).status
    ).toBe(400);

    const oversizedClipsReq = new NextRequest("http://127.0.0.1:3000/api/clips", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=----fake",
        "content-length": String(500 * 1024 * 1024),
      },
      body: "",
    });
    expect((await postClipsRoute(oversizedClipsReq)).status).toBe(413);

    // GET nonexistent clip -> 404
    expect(
      (
        await getClipRoute(new NextRequest("http://127.0.0.1:3000/api/clips/clip_ghost_999"), {
          params: Promise.resolve({ id: "clip_ghost_999" }),
        })
      ).status
    ).toBe(404);

    // Supercut validation edge cases
    expect(
      (
        await postSupercutRoute(
          makeRawJsonReq(
            "http://127.0.0.1:3000/api/supercut",
            "POST",
            JSON.stringify({ job_ids: [clipId] })
          )
        )
      ).status
    ).toBe(400);

    expect(
      (
        await postSupercutRoute(
          makeRawJsonReq(
            "http://127.0.0.1:3000/api/supercut",
            "POST",
            JSON.stringify({ job_ids: ["a", "b", "c", "d", "e", "f"] })
          )
        )
      ).status
    ).toBe(400);

    expect(
      (
        await postSupercutRoute(
          makeRawJsonReq(
            "http://127.0.0.1:3000/api/supercut",
            "POST",
            JSON.stringify({ job_ids: ["clip_missing_1", "clip_missing_2"] })
          )
        )
      ).status
    ).toBe(404);

    // Artists PATCH validation
    expect(
      (
        await patchArtistsRoute(
          makeRawJsonReq(
            "http://127.0.0.1:3000/api/artists",
            "PATCH",
            JSON.stringify({ artist: "   ", manual_review_required: true })
          )
        )
      ).status
    ).toBe(400);

    expect(
      (
        await patchArtistsRoute(
          makeRawJsonReq(
            "http://127.0.0.1:3000/api/artists",
            "PATCH",
            JSON.stringify({ artist: "The Motans", manual_review_required: "yes" })
          )
        )
      ).status
    ).toBe(400);

    // Live concerts nonexistent resources & unauthorized POV actions -> 4xx, never 500
    expect(
      (
        await getLiveRoute(
          new NextRequest("http://127.0.0.1:3000/api/live-concerts/concert/nonexistent_id"),
          { params: Promise.resolve({ path: ["concert", "nonexistent_id"] }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await getLiveRoute(
          new NextRequest("http://127.0.0.1:3000/api/live-concerts/pov/nonexistent_id/frame"),
          { params: Promise.resolve({ path: ["pov", "nonexistent_id", "frame"] }) }
        )
      ).status
    ).toBe(404);

    expect(
      (
        await deleteLiveRoute(
          new NextRequest("http://127.0.0.1:3000/api/live-concerts/pov/nonexistent_id", {
            method: "DELETE",
          }),
          { params: Promise.resolve({ path: ["pov", "nonexistent_id"] }) }
        )
      ).status
    ).toBe(404);

    // Preview URL SSRF guard regression check
    expect(
      isTrustedPreviewUrl("https://cdnt-preview.dzcdn.net/api/1/1/a/b/c.mp3")
    ).toBe(true);
    expect(isTrustedPreviewUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isTrustedPreviewUrl("https://dzcdn.net.attacker.com/x.mp3")).toBe(false);
    expect(isTrustedPreviewUrl("javascript:alert(1)")).toBe(false);
  });

  it("rejects corrupt non-video uploads and audio-only files on POST /api/clips with HTTP 400 (never 500)", async () => {
    const corruptForm = new FormData();
    corruptForm.append("ugc_consent", "true");
    corruptForm.append("contact", "corrupt@test.local");
    corruptForm.append("channel", "email");
    corruptForm.append("stage_qr", "main_stage");
    corruptForm.append(
      "files",
      new Blob(["not a valid mp4 container at all"], { type: "video/mp4" }),
      "corrupt.mp4"
    );

    const corruptRes = await postClipsRoute(
      new NextRequest("http://127.0.0.1:3000/api/clips", {
        method: "POST",
        body: corruptForm,
      })
    );
    expect(corruptRes.status).toBe(400);
    const corruptJson = await corruptRes.json();
    expect(corruptJson.error).toMatch(/not a valid readable video/i);

    // Audio-only MP3 uploaded into video files field -> 400 (no video stream), never 500
    const samplePreview = path.join(ROOT, "public", "seed", "previews", "coldplay-clocks.mp3");
    expect(fs.existsSync(samplePreview)).toBe(true);
    const audioOnlyForm = new FormData();
    audioOnlyForm.append("ugc_consent", "true");
    audioOnlyForm.append("contact", "audioonly@test.local");
    audioOnlyForm.append("channel", "email");
    audioOnlyForm.append("stage_qr", "main_stage");
    audioOnlyForm.append(
      "files",
      new Blob([fs.readFileSync(samplePreview)], { type: "audio/mpeg" }),
      "only-audio.mp3"
    );

    const audioRes = await postClipsRoute(
      new NextRequest("http://127.0.0.1:3000/api/clips", {
        method: "POST",
        body: audioOnlyForm,
      })
    );
    expect(audioRes.status).toBe(400);
    const audioJson = await audioRes.json();
    expect(audioJson.error).toMatch(/does not contain a video stream/i);
  });
});
