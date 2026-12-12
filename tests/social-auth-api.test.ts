import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createSessionToken,
  ensureAuthSessionSecret,
  hashPassword,
  SESSION_COOKIE_NAME,
  verifyPassword,
  verifySessionToken,
} from "@/lib/social/auth";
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
import { POST as clipsRoute } from "@/app/api/clips/route";
import { ClipJobSchema } from "@/lib/schema";

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") || "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return match ? `${SESSION_COOKIE_NAME}=${match[1]}` : "";
}

function makeJsonReq(
  url: string,
  method: string,
  body?: unknown,
  cookie?: string
): NextRequest {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers["cookie"] = cookie;
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("Local Auth & Social Feed Backend API", () => {
  let tempSocialDir: string;
  let prevSocialDir: string | undefined;

  beforeAll(() => {
    prevSocialDir = process.env.ENCORECUT_SOCIAL_DIR;
    tempSocialDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-social-test-"));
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

  it("auto-generates AUTH_SESSION_SECRET in .env.local without altering existing keys, hashes passwords with scrypt, and signs/verifies session tokens", () => {
    const tmpEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-env-test-"));
    const tmpEnvPath = path.join(tmpEnvDir, ".env.local");
    const prevSecret = process.env.AUTH_SESSION_SECRET;

    try {
      fs.writeFileSync(tmpEnvPath, "GEMINI_API_KEY=keep_me_intact\n", "utf-8");
      delete process.env.AUTH_SESSION_SECRET;

      const generated = ensureAuthSessionSecret(tmpEnvPath);
      expect(generated.length).toBeGreaterThanOrEqual(64);

      const content = fs.readFileSync(tmpEnvPath, "utf-8");
      expect(content).toContain("GEMINI_API_KEY=keep_me_intact");
      expect(content).toContain(`AUTH_SESSION_SECRET=${generated}`);

      // Second read returns the exact same persisted secret
      delete process.env.AUTH_SESSION_SECRET;
      const reread = ensureAuthSessionSecret(tmpEnvPath);
      expect(reread).toBe(generated);

      // Password hashing via scryptSync
      const hash = hashPassword("supersecret99");
      expect(hash.startsWith("scrypt:")).toBe(true);
      expect(verifyPassword("supersecret99", hash)).toBe(true);
      expect(verifyPassword("wrongpass", hash)).toBe(false);

      // Signed session token & tamper rejection
      const token = createSessionToken({ userId: "usr_123", handle: "tester" });
      const verified = verifySessionToken(token);
      expect(verified?.userId).toBe("usr_123");
      expect(verified?.handle).toBe("tester");

      const tampered = `${token.slice(0, -4)}AAAA`;
      expect(verifySessionToken(tampered)).toBeNull();
    } finally {
      if (prevSecret) {
        process.env.AUTH_SESSION_SECRET = prevSecret;
      }
      fs.rmSync(tmpEnvDir, { recursive: true, force: true });
    }
  });

  it("supports registration, duplicate rejection, HttpOnly cookie auth, me, logout, credential login, and 1-click Quick Demo Login", async () => {
    // 1. Validation error on short handle/password
    const badRes = await registerRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/register", "POST", {
        handle: "ab",
        displayName: "Bad",
        password: "123",
      })
    );
    expect(badRes.status).toBe(400);

    // 2. Register new user
    const regRes = await registerRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/register", "POST", {
        handle: "@Stage_Vibe",
        displayName: "Maya Lin",
        password: "concert-password-2027",
        badge: "creator",
      })
    );
    expect(regRes.status).toBe(201);
    const setCookieHeader = regRes.headers.get("set-cookie") || "";
    expect(setCookieHeader).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    expect(setCookieHeader.toLowerCase()).toContain("samesite=lax");

    const regData = await regRes.json();
    expect(regData.authenticated).toBe(true);
    expect(regData.user.handle).toBe("stage_vibe");
    expect(regData.user.displayName).toBe("Maya Lin");
    expect(regData.user.badge).toBe("creator");
    expect(regData.user.passwordHash).toBeUndefined();

    const userCookie = extractSessionCookie(regRes);
    expect(userCookie).toContain(`${SESSION_COOKIE_NAME}=`);

    // 3. Duplicate handle rejected with 409
    const dupRes = await registerRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/register", "POST", {
        handle: "stage_vibe",
        displayName: "Duplicate",
        password: "another-password",
      })
    );
    expect(dupRes.status).toBe(409);

    // 4. GET /api/auth/me with cookie returns active profile
    const meRes = await meRoute(
      new NextRequest("http://127.0.0.1:3000/api/auth/me", {
        headers: { cookie: userCookie },
      })
    );
    expect(meRes.status).toBe(200);
    const meData = await meRes.json();
    expect(meData.authenticated).toBe(true);
    expect(meData.user.handle).toBe("stage_vibe");
    expect(Array.isArray(meData.likedPostIds)).toBe(true);
    expect(Array.isArray(meData.bookmarkedPostIds)).toBe(true);
    expect(Array.isArray(meData.followingUserIds)).toBe(true);

    // 5. Logout clears cookie
    const logoutRes = await logoutRoute(
      new NextRequest("http://127.0.0.1:3000/api/auth/logout", {
        method: "POST",
        headers: { cookie: userCookie },
      })
    );
    expect(logoutRes.status).toBe(200);
    expect((logoutRes.headers.get("set-cookie") || "").toLowerCase()).toContain(
      "max-age=0"
    );

    // 6. Wrong password rejected with 401
    const wrongLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        handle: "stage_vibe",
        password: "wrong-password",
      })
    );
    expect(wrongLogin.status).toBe(401);

    // 7. Valid credential login succeeds
    const goodLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        handle: "stage_vibe",
        password: "concert-password-2027",
      })
    );
    expect(goodLogin.status).toBe(200);
    const goodLoginData = await goodLogin.json();
    expect(goodLoginData.user.handle).toBe("stage_vibe");

    // 8. 1-click Quick Demo Login signs into pre-seeded creator account
    const demoRes = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        demo: true,
      })
    );
    expect(demoRes.status).toBe(200);
    const demoData = await demoRes.json();
    expect(demoData.authenticated).toBe(true);
    expect(demoData.user.handle).toBe("alex_frontrow");
    expect(demoData.user.isDemoAccount).toBe(true);
  });

  it("supports publishing posts, cursor-paginated feeds (foryou/following/trending), likes, bookmarks, comments (add/delete/403), follows, and shares", async () => {
    // Sign in as Maya (@stage_vibe) and Demo (@alex_frontrow)
    const mayaLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        handle: "stage_vibe",
        password: "concert-password-2027",
      })
    );
    const mayaCookie = extractSessionCookie(mayaLogin);
    const mayaUser = (await mayaLogin.json()).user;

    const demoLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        demo: true,
      })
    );
    const demoCookie = extractSessionCookie(demoLogin);
    const demoUser = (await demoLogin.json()).user;

    // 1. Publish a post as signed-in creator
    const postRes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "/api/media/reels/clip_seed_motans.mp4",
          rawVideoUrl: "/api/media/raw/the-motans-raw.mp4",
          artist: "The Motans",
          trackTitle: "Weekend",
          stageLabel: "Main Stage",
          stageQr: "main_stage",
          caption: "Testing live studio sync publish from front row!",
          tags: ["#MainStage", "Weekend", "StudioSync"],
          audioModeBadge: "STUDIO MASTER",
          viralScore: 94,
        },
        mayaCookie
      )
    );
    expect(postRes.status).toBe(201);
    const { post: createdPost } = await postRes.json();
    expect(createdPost.author.handle).toBe("stage_vibe");
    expect(createdPost.audioModeBadge).toBe("STUDIO MASTER");
    expect(createdPost.tags).toEqual(["mainstage", "weekend", "studiosync"]);
    expect(createdPost.shareUrl).toBe(`/?planet=feed&post=${createdPost.id}`);

    // 2. Publish a guest post without cookie
    const guestPostRes = await postsRoute(
      makeJsonReq("http://127.0.0.1:3000/api/social/posts", "POST", {
        videoUrl: "/api/media/reels/clip_seed_inna.mp4",
        artist: "INNA",
        trackTitle: "Hot",
        caption: "Guest concert drop",
        audioModeBadge: "RAW MIC",
        guestHandle: "guest_barricade",
      })
    );
    expect(guestPostRes.status).toBe(201);
    const { post: guestPost } = await guestPostRes.json();
    expect(guestPost.author.isGuest).toBe(true);
    expect(guestPost.author.handle).toBe("guest_barricade");
    expect(guestPost.audioModeBadge).toBe("RAW MIC");

    // 3. Unauthenticated like/bookmark/comment/follow return 401
    const unauthLike = await likeRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/like`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect(unauthLike.status).toBe(401);

    const unauthBookmark = await bookmarkRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/bookmark`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect(unauthBookmark.status).toBe(401);

    // 4. Toggle like ON and OFF as Demo user
    const likeOnRes = await likeRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/like`,
        { method: "POST", headers: { cookie: demoCookie } }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect(likeOnRes.status).toBe(200);
    const likeOn = await likeOnRes.json();
    expect(likeOn.liked).toBe(true);
    expect(likeOn.likeCount).toBe(1);

    // Toggle bookmark ON as Demo user
    const bmOnRes = await bookmarkRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/bookmark`,
        { method: "POST", headers: { cookie: demoCookie } }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect(bmOnRes.status).toBe(200);
    const bmOn = await bmOnRes.json();
    expect(bmOn.bookmarked).toBe(true);
    expect(bmOn.bookmarkCount).toBe(1);

    // 5. Follow Maya as Demo user + reject self-follow (400)
    const selfFollowRes = await followRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/users/${demoUser.id}/follow`,
        { method: "POST", headers: { cookie: demoCookie } }
      ),
      { params: Promise.resolve({ userId: demoUser.id }) }
    );
    expect(selfFollowRes.status).toBe(400);

    const followRes = await followRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/users/${mayaUser.id}/follow`,
        { method: "POST", headers: { cookie: demoCookie } }
      ),
      { params: Promise.resolve({ userId: mayaUser.id }) }
    );
    expect(followRes.status).toBe(200);
    const followData = await followRes.json();
    expect(followData.following).toBe(true);
    expect(followData.followerCount).toBe(1);

    // 6. Feed pagination across foryou, following, trending
    const page1Res = await feedRoute(
      new NextRequest(
        "http://127.0.0.1:3000/api/social/feed?tab=foryou&limit=3",
        { headers: { cookie: demoCookie } }
      )
    );
    expect(page1Res.status).toBe(200);
    const page1 = await page1Res.json();
    expect(page1.posts.length).toBe(3);
    expect(page1.hasMore).toBe(true);
    expect(typeof page1.nextCursor).toBe("string");

    const page2Res = await feedRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/feed?tab=foryou&limit=3&cursor=${encodeURIComponent(page1.nextCursor)}`,
        { headers: { cookie: demoCookie } }
      )
    );
    const page2 = await page2Res.json();
    expect(page2.posts.length).toBe(3);
    const page1Ids = new Set(page1.posts.map((p: { id: string }) => p.id));
    for (const p of page2.posts) {
      expect(page1Ids.has(p.id)).toBe(false);
    }

    // Following tab includes Maya's newly published post with viewer flags set
    const followingRes = await feedRoute(
      new NextRequest(
        "http://127.0.0.1:3000/api/social/feed?tab=following&limit=20",
        { headers: { cookie: demoCookie } }
      )
    );
    const followingData = await followingRes.json();
    const foundMayaPost = followingData.posts.find(
      (p: { id: string }) => p.id === createdPost.id
    );
    expect(foundMayaPost).toBeDefined();
    expect(foundMayaPost.viewerHasLiked).toBe(true);
    expect(foundMayaPost.viewerHasBookmarked).toBe(true);
    expect(foundMayaPost.viewerIsFollowing).toBe(true);

    // Trending tab sorts descending by engagement
    const trendingRes = await feedRoute(
      new NextRequest(
        "http://127.0.0.1:3000/api/social/feed?tab=trending&limit=10"
      )
    );
    const trendingData = await trendingRes.json();
    expect(trendingData.posts.length).toBeGreaterThanOrEqual(6);

    // 7. Comments: add comment, fetch, forbid deleting another user's comment (403), delete own comment
    const addCommentRes = await postCommentRoute(
      makeJsonReq(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/comments`,
        "POST",
        { text: "Insane audio clarity on that chorus!" },
        demoCookie
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect(addCommentRes.status).toBe(201);
    const { comment: addedComment, commentCount } = await addCommentRes.json();
    expect(commentCount).toBe(1);
    expect(addedComment.authorHandle).toBe("alex_frontrow");
    expect(addedComment.canDelete).toBe(true);

    const listCommentsRes = await getCommentsRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/comments`,
        { headers: { cookie: demoCookie } }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    const listComments = await listCommentsRes.json();
    expect(listComments.comments.length).toBe(1);
    expect(listComments.comments[0].text).toBe(
      "Insane audio clarity on that chorus!"
    );

    // Maya cannot delete Demo's comment -> 403
    const forbiddenDel = await deleteCommentRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/comments?commentId=${addedComment.id}`,
        { method: "DELETE", headers: { cookie: mayaCookie } }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect(forbiddenDel.status).toBe(403);

    // Demo can delete own comment via [commentId] route
    const ownDel = await deleteCommentByIdRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/comments/${addedComment.id}`,
        { method: "DELETE", headers: { cookie: demoCookie } }
      ),
      {
        params: Promise.resolve({
          postId: createdPost.id,
          commentId: addedComment.id,
        }),
      }
    );
    expect(ownDel.status).toBe(200);
    expect((await ownDel.json()).commentCount).toBe(0);

    // 8. Share increments shareCount and returns deep-link URL
    const shareRes = await shareRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/share`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect(shareRes.status).toBe(200);
    const shareData = await shareRes.json();
    expect(shareData.shareCount).toBe(1);
    expect(shareData.shareUrl).toBe(`/?planet=feed&post=${createdPost.id}`);

    // 9. Toggle like OFF works cleanly
    const likeOffRes = await likeRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${createdPost.id}/like`,
        { method: "POST", headers: { cookie: demoCookie } }
      ),
      { params: Promise.resolve({ postId: createdPost.id }) }
    );
    expect((await likeOffRes.json()).liked).toBe(false);
  });

  it("publishes directly from POST /api/clips when publish_to_feed=true while preserving the locked ClipJob schema", async () => {
    const demoLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        demo: true,
      })
    );
    const demoCookie = extractSessionCookie(demoLogin);

    const clipRes = await clipsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/clips",
        "POST",
        {
          sample_slot_id: "slot_the_motans_main",
          stage_qr: "main_stage",
          contact: "+40722111222",
          channel: "whatsapp",
          ugc_consent: true,
          audio_mode: "eq_master",
          publish_to_feed: true,
          caption: "Direct publish right after FFmpeg master!",
          tags: ["mainstage", "rawrescue"],
        },
        demoCookie
      )
    );
    expect(clipRes.status).toBe(201);
    const payload = await clipRes.json();

    // Locked top-level ClipJob schema still passes strict validation
    const validated = ClipJobSchema.safeParse(payload.job);
    expect(validated.success).toBe(true);
    expect(payload.socialPost).toBeDefined();
    expect(payload.socialPost.author.handle).toBe("alex_frontrow");
    expect(payload.socialPost.audioModeBadge).toBe("RAW MIC");
    expect(payload.socialPost.caption).toBe(
      "Direct publish right after FFmpeg master!"
    );
    expect(payload.job.meta.social_post_id).toBe(payload.socialPost.id);
  }, 60_000);

  it("seeds realistic community users, posts, and comments on disk with zero forbidden brand names", () => {
    const seededDir = path.join(process.cwd(), "data", "runtime", "social");
    const usersFile = path.join(seededDir, "users.json");
    const postsFile = path.join(seededDir, "posts.json");
    const commentsFile = path.join(seededDir, "comments.json");

    expect(fs.existsSync(usersFile)).toBe(true);
    expect(fs.existsSync(postsFile)).toBe(true);
    expect(fs.existsSync(commentsFile)).toBe(true);

    const combinedText = [
      fs.readFileSync(usersFile, "utf-8"),
      fs.readFileSync(postsFile, "utf-8"),
      fs.readFileSync(commentsFile, "utf-8"),
    ].join("\n");

    expect(combinedText).not.toMatch(/beach,\s*please|beach\s+please|nibiru/i);

    const users = JSON.parse(fs.readFileSync(usersFile, "utf-8"));
    const posts = JSON.parse(fs.readFileSync(postsFile, "utf-8"));
    const comments = JSON.parse(fs.readFileSync(commentsFile, "utf-8"));

    expect(users.length).toBeGreaterThanOrEqual(4);
    expect(posts.length).toBeGreaterThanOrEqual(4);
    expect(comments.length).toBeGreaterThanOrEqual(4);
  });

  it("supports 2-level threaded comment replies (parentCommentId/replyToHandle), rejects invalid/cross-post parents with 404, and cascade-deletes parent threads cleanly", async () => {
    const mayaLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        handle: "stage_vibe",
        password: "concert-password-2027",
      })
    );
    const mayaCookie = extractSessionCookie(mayaLogin);

    const demoLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        demo: true,
      })
    );
    const demoCookie = extractSessionCookie(demoLogin);

    // 1. Seeded threaded replies exist out of the box
    const seededRes = await getCommentsRoute(
      new NextRequest(
        "http://127.0.0.1:3000/api/social/posts/post_seed_motans/comments",
        { headers: { cookie: demoCookie } }
      ),
      { params: Promise.resolve({ postId: "post_seed_motans" }) }
    );
    expect(seededRes.status).toBe(200);
    const seededData = await seededRes.json();
    const seededReply = seededData.comments.find(
      (c: { id: string }) => c.id === "cmt_seed_1_reply_1"
    );
    expect(seededReply).toBeDefined();
    expect(seededReply.parentCommentId).toBe("cmt_seed_1");
    expect(seededReply.replyToHandle).toBe("mara_sound");

    // 2. Create two fresh posts so we can test cross-post parent rejection too
    const postARes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "/api/media/reels/clip_seed_motans.mp4",
          artist: "The Motans",
          trackTitle: "Weekend",
          caption: "Threaded test post A",
        },
        mayaCookie
      )
    );
    expect(postARes.status).toBe(201);
    const postA = (await postARes.json()).post;

    const postBRes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "/api/media/reels/clip_seed_inna.mp4",
          artist: "INNA",
          trackTitle: "Hot",
          caption: "Threaded test post B",
        },
        demoCookie
      )
    );
    expect(postBRes.status).toBe(201);
    const postB = (await postBRes.json()).post;

    // 3. Create parent comment on post A as Maya
    const parentRes = await postCommentRoute(
      makeJsonReq(
        `http://127.0.0.1:3000/api/social/posts/${postA.id}/comments`,
        "POST",
        { text: "Parent comment on the drop!" },
        mayaCookie
      ),
      { params: Promise.resolve({ postId: postA.id }) }
    );
    expect(parentRes.status).toBe(201);
    const { comment: parentComment } = await parentRes.json();
    expect(parentComment.parentCommentId).toBeUndefined();
    expect(parentComment.replyToHandle).toBeUndefined();

    // 4. Reply to parent comment as Demo -> sets parentCommentId & replyToHandle
    const reply1Res = await postCommentRoute(
      makeJsonReq(
        `http://127.0.0.1:3000/api/social/posts/${postA.id}/comments`,
        "POST",
        {
          text: "First reply tagging Maya!",
          parentCommentId: parentComment.id,
        },
        demoCookie
      ),
      { params: Promise.resolve({ postId: postA.id }) }
    );
    expect(reply1Res.status).toBe(201);
    const { comment: reply1, commentCount: countAfterReply1 } =
      await reply1Res.json();
    expect(reply1.parentCommentId).toBe(parentComment.id);
    expect(reply1.replyToHandle).toBe("stage_vibe");
    expect(countAfterReply1).toBe(2);

    // 5. Reply to a reply as Maya -> flattens parentCommentId to root parent while tagging reply1 author
    const reply2Res = await postCommentRoute(
      makeJsonReq(
        `http://127.0.0.1:3000/api/social/posts/${postA.id}/comments`,
        "POST",
        {
          text: "Flattened reply back to Alex!",
          parentCommentId: reply1.id,
        },
        mayaCookie
      ),
      { params: Promise.resolve({ postId: postA.id }) }
    );
    expect(reply2Res.status).toBe(201);
    const { comment: reply2, commentCount: countAfterReply2 } =
      await reply2Res.json();
    expect(reply2.parentCommentId).toBe(parentComment.id);
    expect(reply2.replyToHandle).toBe("alex_frontrow");
    expect(countAfterReply2).toBe(3);

    // 6. Missing parentCommentId -> 404
    const missingParentRes = await postCommentRoute(
      makeJsonReq(
        `http://127.0.0.1:3000/api/social/posts/${postA.id}/comments`,
        "POST",
        {
          text: "Should fail 404",
          parentCommentId: "cmt_nonexistent_parent",
        },
        demoCookie
      ),
      { params: Promise.resolve({ postId: postA.id }) }
    );
    expect(missingParentRes.status).toBe(404);

    // 7. Cross-post parentCommentId (parent belongs to postA, replying on postB) -> 404
    const crossPostParentRes = await postCommentRoute(
      makeJsonReq(
        `http://127.0.0.1:3000/api/social/posts/${postB.id}/comments`,
        "POST",
        {
          text: "Cross-post parent should fail 404",
          parentCommentId: parentComment.id,
        },
        demoCookie
      ),
      { params: Promise.resolve({ postId: postB.id }) }
    );
    expect(crossPostParentRes.status).toBe(404);

    // 8. Deleting parent comment cascade-deletes all child replies & leaves zero orphans
    const deleteParentRes = await deleteCommentByIdRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${postA.id}/comments/${parentComment.id}`,
        { method: "DELETE", headers: { cookie: mayaCookie } }
      ),
      {
        params: Promise.resolve({
          postId: postA.id,
          commentId: parentComment.id,
        }),
      }
    );
    expect(deleteParentRes.status).toBe(200);
    const deletePayload = await deleteParentRes.json();
    expect(deletePayload.deletedId).toBe(parentComment.id);
    expect(deletePayload.deletedIds).toEqual(
      expect.arrayContaining([parentComment.id, reply1.id, reply2.id])
    );
    expect(deletePayload.deletedIds.length).toBe(3);
    expect(deletePayload.commentCount).toBe(0);

    const afterDeleteListRes = await getCommentsRoute(
      new NextRequest(
        `http://127.0.0.1:3000/api/social/posts/${postA.id}/comments`,
        { headers: { cookie: mayaCookie } }
      ),
      { params: Promise.resolve({ postId: postA.id }) }
    );
    const afterDeleteList = await afterDeleteListRes.json();
    expect(afterDeleteList.comments).toEqual([]);
    expect(afterDeleteList.commentCount).toBe(0);
  });

  it("enforces trending feed engagement ordering, serializes rapid concurrent like/bookmark toggles, and rejects unsafe or empty post payloads with 400", async () => {
    const mayaLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        handle: "stage_vibe",
        password: "concert-password-2027",
      })
    );
    const mayaCookie = extractSessionCookie(mayaLogin);

    const demoLogin = await loginRoute(
      makeJsonReq("http://127.0.0.1:3000/api/auth/login", "POST", {
        demo: true,
      })
    );
    const demoCookie = extractSessionCookie(demoLogin);

    // 1. Unsafe & empty post payload rejections (400)
    const emptyRes = await postsRoute(
      makeJsonReq("http://127.0.0.1:3000/api/social/posts", "POST", {}, mayaCookie)
    );
    expect(emptyRes.status).toBe(400);

    const jsProtoRes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "javascript:alert(1)",
          caption: "Bad protocol",
        },
        mayaCookie
      )
    );
    expect(jsProtoRes.status).toBe(400);

    const traversalRes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "/api/media/reels/../../.env.local",
          caption: "Traversal attempt",
        },
        mayaCookie
      )
    );
    expect(traversalRes.status).toBe(400);

    const dataUriRes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "data:text/html,<script>alert(1)</script>",
          caption: "Data URI attempt",
        },
        mayaCookie
      )
    );
    expect(dataUriRes.status).toBe(400);

    const xssCaptionRes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "/api/media/reels/clip_seed_motans.mp4",
          caption: "<script>alert('xss')</script> live set",
        },
        mayaCookie
      )
    );
    expect(xssCaptionRes.status).toBe(400);

    // 2. Create a fresh post and test rapid concurrent like & bookmark toggles
    const targetRes = await postsRoute(
      makeJsonReq(
        "http://127.0.0.1:3000/api/social/posts",
        "POST",
        {
          videoUrl: "/api/media/reels/clip_seed_uzi.mp4",
          artist: "Lil Uzi Vert",
          trackTitle: "Just Wanna Rock",
          caption: "Concurrency & trending test post",
          viralScore: 99,
        },
        mayaCookie
      )
    );
    expect(targetRes.status).toBe(201);
    const targetPost = (await targetRes.json()).post;

    // 5 rapid concurrent likes from Demo (odd count -> final liked === true, count === 1)
    const rapidLikes = await Promise.all(
      Array.from({ length: 5 }, () =>
        likeRoute(
          new NextRequest(
            `http://127.0.0.1:3000/api/social/posts/${targetPost.id}/like`,
            { method: "POST", headers: { cookie: demoCookie } }
          ),
          { params: Promise.resolve({ postId: targetPost.id }) }
        )
      )
    );
    for (const res of rapidLikes) {
      expect(res.status).toBe(200);
    }

    // 4 rapid concurrent bookmarks from Demo (even count -> final bookmarked === false, count === 0)
    const rapidBookmarks = await Promise.all(
      Array.from({ length: 4 }, () =>
        bookmarkRoute(
          new NextRequest(
            `http://127.0.0.1:3000/api/social/posts/${targetPost.id}/bookmark`,
            { method: "POST", headers: { cookie: demoCookie } }
          ),
          { params: Promise.resolve({ postId: targetPost.id }) }
        )
      )
    );
    for (const res of rapidBookmarks) {
      expect(res.status).toBe(200);
    }

    // Concurrent like + bookmark from Maya at the exact same moment as Demo bookmark ON
    const [mayaLikeRes, mayaBmRes, demoBmOnRes] = await Promise.all([
      likeRoute(
        new NextRequest(
          `http://127.0.0.1:3000/api/social/posts/${targetPost.id}/like`,
          { method: "POST", headers: { cookie: mayaCookie } }
        ),
        { params: Promise.resolve({ postId: targetPost.id }) }
      ),
      bookmarkRoute(
        new NextRequest(
          `http://127.0.0.1:3000/api/social/posts/${targetPost.id}/bookmark`,
          { method: "POST", headers: { cookie: mayaCookie } }
        ),
        { params: Promise.resolve({ postId: targetPost.id }) }
      ),
      bookmarkRoute(
        new NextRequest(
          `http://127.0.0.1:3000/api/social/posts/${targetPost.id}/bookmark`,
          { method: "POST", headers: { cookie: demoCookie } }
        ),
        { params: Promise.resolve({ postId: targetPost.id }) }
      ),
    ]);
    expect(mayaLikeRes.status).toBe(200);
    expect(mayaBmRes.status).toBe(200);
    expect(demoBmOnRes.status).toBe(200);

    // Boost targetPost shares so it strictly tops the trending leaderboard
    for (let i = 0; i < 30; i++) {
      const sRes = await shareRoute(
        new NextRequest(
          `http://127.0.0.1:3000/api/social/posts/${targetPost.id}/share`,
          { method: "POST" }
        ),
        { params: Promise.resolve({ postId: targetPost.id }) }
      );
      expect(sRes.status).toBe(200);
    }

    // 3. Verify trending feed ordering is strictly non-increasing by engagement score & targetPost is #1
    const trendingRes = await feedRoute(
      new NextRequest(
        "http://127.0.0.1:3000/api/social/feed?tab=trending&limit=25",
        { headers: { cookie: demoCookie } }
      )
    );
    expect(trendingRes.status).toBe(200);
    const trendingData = await trendingRes.json();
    expect(trendingData.posts.length).toBeGreaterThanOrEqual(6);
    expect(trendingData.posts[0].id).toBe(targetPost.id);
    expect(trendingData.posts[0].likeCount).toBe(2);
    expect(trendingData.posts[0].bookmarkCount).toBe(2);
    expect(trendingData.posts[0].shareCount).toBe(30);
    expect(trendingData.posts[0].viewerHasLiked).toBe(true);
    expect(trendingData.posts[0].viewerHasBookmarked).toBe(true);

    const trendingScore = (p: {
      likeCount: number;
      commentCount: number;
      bookmarkCount: number;
      shareCount: number;
      viralScore: number;
    }) =>
      p.likeCount * 3 +
      p.commentCount * 4 +
      p.bookmarkCount * 3 +
      p.shareCount * 5 +
      p.viralScore * 0.5;

    for (let i = 1; i < trendingData.posts.length; i++) {
      expect(trendingScore(trendingData.posts[i - 1])).toBeGreaterThanOrEqual(
        trendingScore(trendingData.posts[i])
      );
    }
  });
});
