import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  deriveInitials,
  HANDLE_REGEX,
  hasDangerousHtml,
  isSafeMediaUrl,
  normalizeHandle,
  pickAvatarColor,
  sanitizeText,
  SocialCommentRecordSchema,
  SocialPostRecordSchema,
  SocialUserRecordSchema,
  type AudioModeBadge,
  type EnrichedSocialPost,
  type FeedTab,
  type PublicSocialComment,
  type PublicSocialUser,
  type SocialCommentRecord,
  type SocialPostRecord,
  type SocialUserRecord,
  type UserBadge,
} from "@/lib/social/schema";
import {
  hashPasswordAsync,
  isDemoLoginEnabled,
  verifyPasswordAsync,
} from "@/lib/social/auth";
import { buildInitialSocialSeed } from "@/lib/social/seed-data";
import { safeJsonParse } from "@/lib/social/http";

// The seeded demo creator (fixed id; registered users get random hex ids, so no collision).
// Accepted even when an older users.json predates the `isDemoAccount` flag.
const SEEDED_DEMO_USER_ID = "usr_alex_frontrow";
const isDemoUser = (u: SocialUserRecord) => Boolean(u.isDemoAccount) || u.id === SEEDED_DEMO_USER_ID;
import { getClipJob } from "@/lib/store";
import type { ClipJob } from "@/lib/schema";

export class SocialError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "SocialError";
    this.status = status;
  }
}

export function getSocialDir(): string {
  return (
    process.env.ENCORECUT_SOCIAL_DIR ||
    path.join(process.cwd(), "data", "runtime", "social")
  );
}

function getSocialPaths() {
  const dir = getSocialDir();
  return {
    dir,
    usersFile: path.join(dir, "users.json"),
    postsFile: path.join(dir, "posts.json"),
    commentsFile: path.join(dir, "comments.json"),
  };
}

// Serialized in-process write mutex so concurrent likes/comments/bookmarks never clobber JSON
let writeQueue: Promise<unknown> = Promise.resolve();
function withSocialLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), "utf-8");
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpFile, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (
          (code === "EPERM" || code === "EBUSY" || code === "EACCES") &&
          attempt < 4
        ) {
          const until = Date.now() + 15 * (attempt + 1);
          while (Date.now() < until) {
            // brief synchronous retry backoff for Windows file handle release
          }
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = safeJsonParse<unknown>(raw);
    if (Array.isArray(fallback) && !Array.isArray(parsed)) {
      return fallback;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function ensureSocialSeeded(force = false): {
  seeded: boolean;
  usersCount: number;
  postsCount: number;
  commentsCount: number;
} {
  const { dir, usersFile, postsFile, commentsFile } = getSocialPaths();
  fs.mkdirSync(dir, { recursive: true });

  const alreadyExists =
    fs.existsSync(usersFile) &&
    fs.existsSync(postsFile) &&
    fs.existsSync(commentsFile);

  if (alreadyExists && !force) {
    const users = readUsersRaw();
    const posts = readPostsRaw();
    const comments = readCommentsRaw();
    return {
      seeded: false,
      usersCount: users.length,
      postsCount: posts.length,
      commentsCount: comments.length,
    };
  }

  const bundle = buildInitialSocialSeed();
  writeJsonAtomic(usersFile, bundle.users);
  writeJsonAtomic(postsFile, bundle.posts);
  writeJsonAtomic(commentsFile, bundle.comments);

  return {
    seeded: true,
    usersCount: bundle.users.length,
    postsCount: bundle.posts.length,
    commentsCount: bundle.comments.length,
  };
}

function readUsersRaw(): SocialUserRecord[] {
  const { usersFile } = getSocialPaths();
  const raw = readJsonSafe<unknown[]>(usersFile, []);
  const out: SocialUserRecord[] = [];
  for (const item of raw) {
    const res = SocialUserRecordSchema.safeParse(item);
    if (res.success) out.push(res.data);
  }
  return out;
}

function readPostsRaw(): SocialPostRecord[] {
  const { postsFile } = getSocialPaths();
  const raw = readJsonSafe<unknown[]>(postsFile, []);
  const out: SocialPostRecord[] = [];
  for (const item of raw) {
    const res = SocialPostRecordSchema.safeParse(item);
    if (res.success) out.push(res.data);
  }
  return out;
}

function readCommentsRaw(): SocialCommentRecord[] {
  const { commentsFile } = getSocialPaths();
  const raw = readJsonSafe<unknown[]>(commentsFile, []);
  const out: SocialCommentRecord[] = [];
  for (const item of raw) {
    const res = SocialCommentRecordSchema.safeParse(item);
    if (res.success) out.push(res.data);
  }
  return out;
}

function readAllEnsured() {
  ensureSocialSeeded(false);
  return {
    users: readUsersRaw(),
    posts: readPostsRaw(),
    comments: readCommentsRaw(),
  };
}

export function toPublicUser(
  user: SocialUserRecord,
  allUsers: SocialUserRecord[],
  allPosts: SocialPostRecord[]
): PublicSocialUser {
  const followerCount = allUsers.filter((u) =>
    u.followingUserIds.includes(user.id)
  ).length;
  const postCount = allPosts.filter((p) => p.authorId === user.id).length;

  return {
    id: user.id,
    handle: user.handle,
    displayName: user.displayName,
    badge: user.badge,
    bio: user.bio,
    avatarColor: user.avatarColor,
    avatarInitials: user.avatarInitials,
    isDemoAccount: user.isDemoAccount,
    followerCount,
    followingCount: user.followingUserIds.length,
    postCount,
    createdAt: user.createdAt,
  };
}

export function getUserProfileById(userId: string): {
  user: PublicSocialUser;
  likedPostIds: string[];
  bookmarkedPostIds: string[];
  followingUserIds: string[];
} | null {
  const { users, posts } = readAllEnsured();
  const found = users.find((u) => u.id === userId);
  if (!found) return null;
  return {
    user: toPublicUser(found, users, posts),
    likedPostIds: [...found.likedPostIds],
    bookmarkedPostIds: [...found.bookmarkedPostIds],
    followingUserIds: [...found.followingUserIds],
  };
}

export function getDemoAccountSummary(): {
  handle: string;
  displayName: string;
  badge: UserBadge;
} | null {
  if (!isDemoLoginEnabled()) return null;
  const { users } = readAllEnsured();
  const demo =
    users.find(isDemoUser);
  // Never fall back to a real account: demo login has no password, so picking e.g. the
  // newest registered user (users[0]) or someone who registered the demo handle would let
  // anyone sign in as them.
  if (!demo) return null;
  return {
    handle: demo.handle,
    displayName: demo.displayName,
    badge: demo.badge,
  };
}

export async function registerUser(input: {
  handle: string;
  displayName: string;
  password: string;
  badge?: UserBadge;
  bio?: string;
}): Promise<{
  user: PublicSocialUser;
  likedPostIds: string[];
  bookmarkedPostIds: string[];
  followingUserIds: string[];
}> {
  // Hash before taking the write lock: the slow KDF must not serialize every other write.
  const passwordHash = await hashPasswordAsync(input.password);
  return withSocialLock(() => {
    const { users, posts } = readAllEnsured();
    const { usersFile } = getSocialPaths();

    const handle = normalizeHandle(input.handle);
    if (users.some((u) => u.handle === handle)) {
      throw new SocialError(`Handle @${handle} is already taken.`, 409);
    }

    const displayName = input.displayName.trim();
    const record: SocialUserRecord = {
      id: `usr_${crypto.randomBytes(5).toString("hex")}`,
      handle,
      displayName,
      badge: input.badge ?? "fan",
      bio: (input.bio ?? "").trim(),
      avatarColor: pickAvatarColor(handle),
      avatarInitials: deriveInitials(displayName, handle.slice(0, 2).toUpperCase()),
      passwordHash,
      likedPostIds: [],
      bookmarkedPostIds: [],
      followingUserIds: [],
      createdAt: new Date().toISOString(),
    };

    const nextUsers = [record, ...users];
    writeJsonAtomic(usersFile, nextUsers);

    return {
      user: toPublicUser(record, nextUsers, posts),
      likedPostIds: [],
      bookmarkedPostIds: [],
      followingUserIds: [],
    };
  });
}

export async function authenticateUser(input: {
  handle: string;
  password: string;
}): Promise<{
  user: PublicSocialUser;
  likedPostIds: string[];
  bookmarkedPostIds: string[];
  followingUserIds: string[];
}> {
  const { users, posts } = readAllEnsured();
  const handle = normalizeHandle(input.handle);
  const found = users.find((u) => u.handle === handle);

  // Always run the KDF (dummy hash for unknown handles): equal timing for both failures.
  const ok = await verifyPasswordAsync(input.password, found?.passwordHash ?? null);
  if (!found || !ok) {
    throw new SocialError("Invalid handle or password.", 401);
  }

  return {
    user: toPublicUser(found, users, posts),
    likedPostIds: [...found.likedPostIds],
    bookmarkedPostIds: [...found.bookmarkedPostIds],
    followingUserIds: [...found.followingUserIds],
  };
}

export async function loginDemoUser(preferredHandle?: string): Promise<{
  user: PublicSocialUser;
  likedPostIds: string[];
  bookmarkedPostIds: string[];
  followingUserIds: string[];
}> {
  if (!isDemoLoginEnabled()) {
    throw new SocialError("Demo login is disabled in production.", 403);
  }
  const { users, posts } = readAllEnsured();
  const normalized = preferredHandle ? normalizeHandle(preferredHandle) : null;

  const found =
    (normalized
      ? users.find((u) => u.handle === normalized && isDemoUser(u))
      : undefined) ??
    users.find(isDemoUser);
  // Never fall back to a real account: demo login has no password, so picking e.g. the
  // newest registered user (users[0]) or someone who registered the demo handle would let
  // anyone sign in as them.

  if (!found) {
    throw new SocialError("No demo creator account is available.", 404);
  }

  return {
    user: toPublicUser(found, users, posts),
    likedPostIds: [...found.likedPostIds],
    bookmarkedPostIds: [...found.bookmarkedPostIds],
    followingUserIds: [...found.followingUserIds],
  };
}

export function normalizeTags(rawTags?: string[]): string[] {
  if (!rawTags || rawTags.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of rawTags) {
    const clean = tag
      .trim()
      .replace(/^#+/, "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "");
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean.slice(0, 40));
    if (out.length >= 8) break;
  }
  return out;
}

export function deriveAudioModeBadge(
  audioMode?: string,
  explicit?: AudioModeBadge
): AudioModeBadge {
  if (explicit) return explicit;
  return audioMode === "eq_master" ? "RAW MIC" : "STUDIO MASTER";
}

function enrichPost(
  post: SocialPostRecord,
  usersById: Map<string, SocialUserRecord>,
  commentCountByPostId: Map<string, number>,
  viewer: SocialUserRecord | null
): EnrichedSocialPost {
  const authorRecord =
    post.authorId !== "guest" ? usersById.get(post.authorId) : undefined;
  const isGuest = post.authorId === "guest" || !authorRecord;

  return {
    id: post.id,
    jobId: post.jobId,
    author: {
      id: authorRecord ? authorRecord.id : post.authorId,
      handle: authorRecord ? authorRecord.handle : post.authorHandle,
      displayName: authorRecord
        ? authorRecord.displayName
        : post.authorDisplayName,
      badge: authorRecord ? authorRecord.badge : post.authorBadge,
      avatarColor: authorRecord
        ? authorRecord.avatarColor
        : post.authorAvatarColor,
      avatarInitials: authorRecord
        ? authorRecord.avatarInitials
        : post.authorAvatarInitials,
      isGuest,
    },
    caption: post.caption,
    tags: post.tags,
    audioModeBadge: post.audioModeBadge,
    stageLabel: post.stageLabel,
    stageQr: post.stageQr,
    artist: post.artist,
    trackTitle: post.trackTitle,
    albumCoverUrl: post.albumCoverUrl,
    videoUrl: post.videoUrl,
    rawVideoUrl: post.rawVideoUrl,
    studioPreviewUrl: post.studioPreviewUrl,
    viralScore: post.viralScore,
    durationSec: post.durationSec,
    likeCount: post.likedByUserIds.length,
    commentCount: commentCountByPostId.get(post.id) ?? 0,
    bookmarkCount: post.bookmarkedByUserIds.length,
    shareCount: post.shareCount,
    viewerHasLiked: viewer ? post.likedByUserIds.includes(viewer.id) : false,
    viewerHasBookmarked: viewer
      ? post.bookmarkedByUserIds.includes(viewer.id)
      : false,
    viewerIsFollowing:
      viewer && authorRecord
        ? viewer.followingUserIds.includes(authorRecord.id)
        : false,
    shareUrl: `/?planet=feed&post=${encodeURIComponent(post.id)}`,
    createdAt: post.createdAt,
  };
}

export interface CreatePostInput {
  jobId?: string;
  job?: ClipJob;
  videoUrl?: string;
  rawVideoUrl?: string;
  studioPreviewUrl?: string;
  albumCoverUrl?: string;
  caption?: string;
  tags?: string[];
  audioModeBadge?: AudioModeBadge;
  artist?: string;
  trackTitle?: string;
  stageLabel?: string;
  stageQr?: string;
  viralScore?: number;
  durationSec?: number;
  guestHandle?: string;
  guestDisplayName?: string;
}

export async function createSocialPost(
  input: CreatePostInput,
  viewerUserId: string | null
): Promise<EnrichedSocialPost> {
  let resolvedJob: ClipJob | null = input.job ?? null;
  if (!resolvedJob && input.jobId) {
    resolvedJob = await getClipJob(input.jobId);
    if (!resolvedJob) {
      throw new SocialError(`Clip job ${input.jobId} not found.`, 404);
    }
  }

  return withSocialLock(() => {
    const { users, posts, comments } = readAllEnsured();
    const { postsFile } = getSocialPaths();

    const viewer = viewerUserId
      ? users.find((u) => u.id === viewerUserId) ?? null
      : null;
    if (viewerUserId && !viewer) {
      throw new SocialError("Sign in required.", 401);
    }

    const videoUrl =
      input.videoUrl?.trim() || resolvedJob?.outputs.rendered_reel_url?.trim();
    if (!videoUrl) {
      throw new SocialError(
        "A rendered reel videoUrl or completed jobId is required to publish.",
        400
      );
    }
    if (!isSafeMediaUrl(videoUrl)) {
      throw new SocialError(
        "videoUrl must be a safe local /api/media/ or /seed/ path or an http(s) URL.",
        400
      );
    }

    const resolveOptionalMediaUrl = (
      explicit?: string,
      fallback?: string
    ): string | undefined => {
      const candidate = explicit?.trim() || fallback?.trim();
      if (!candidate) return undefined;
      if (!isSafeMediaUrl(candidate)) {
        if (explicit?.trim()) {
          throw new SocialError(
            "Media URL must be a safe local /api/media/ or /seed/ path or an http(s) URL.",
            400
          );
        }
        return undefined;
      }
      return candidate;
    };

    const rawVideoUrl = resolveOptionalMediaUrl(
      input.rawVideoUrl,
      resolvedJob?.outputs.raw_video_url
    );
    const studioPreviewUrl = resolveOptionalMediaUrl(
      input.studioPreviewUrl,
      resolvedJob?.audio_match.studio_preview_url
    );
    const albumCoverUrl = resolveOptionalMediaUrl(
      input.albumCoverUrl,
      resolvedJob?.meta?.album_cover_medium || resolvedJob?.meta?.album_cover_xl
    );

    const artist = sanitizeText(
      input.artist || resolvedJob?.audio_match.artist || "Live Artist"
    );
    const trackTitle = sanitizeText(
      input.trackTitle ||
        resolvedJob?.audio_match.track_title ||
        "Concert Highlight"
    );
    const stageQr = sanitizeText(
      input.stageQr || resolvedJob?.fan.stage_qr || "main_stage"
    );
    const stageLabel = sanitizeText(
      input.stageLabel ||
        resolvedJob?.meta?.stage_label ||
        stageQr
          .replace(/_/g, " ")
          .replace(/\b\w/g, (ch) => ch.toUpperCase())
    );

    const autoTags = [
      stageLabel.replace(/\s+/g, ""),
      artist.replace(/\s+/g, ""),
      trackTitle.replace(/\s+/g, ""),
    ];
    const tags = normalizeTags(
      input.tags && input.tags.length > 0 ? input.tags : autoTags
    );

    let guestCleanHandle = `guest_${crypto.randomBytes(2).toString("hex")}`;
    if (!viewer && input.guestHandle?.trim()) {
      const normalizedGuest = normalizeHandle(input.guestHandle);
      if (!HANDLE_REGEX.test(normalizedGuest)) {
        throw new SocialError(
          "Guest handle must be 3–24 lowercase letters, numbers, or underscores.",
          400
        );
      }
      if (users.some((u) => u.handle === normalizedGuest)) {
        throw new SocialError(
          "That handle belongs to a registered account. Sign in to post under it.",
          409
        );
      }
      guestCleanHandle = normalizedGuest;
    }
    const guestDisplay = sanitizeText(
      input.guestDisplayName || `Guest @${guestCleanHandle}`
    );

    const audioModeBadge = deriveAudioModeBadge(
      resolvedJob?.meta?.audio_mode,
      input.audioModeBadge
    );

    const caption = sanitizeText(
      input.caption || `${artist} — ${trackTitle} live from ${stageLabel}.`
    );

    if (
      hasDangerousHtml(caption) ||
      hasDangerousHtml(artist) ||
      hasDangerousHtml(trackTitle) ||
      hasDangerousHtml(stageLabel) ||
      hasDangerousHtml(guestDisplay)
    ) {
      throw new SocialError(
        "Post text contains disallowed HTML or script content.",
        400
      );
    }

    const post: SocialPostRecord = {
      id: `post_${crypto.randomBytes(5).toString("hex")}`,
      jobId: resolvedJob?.job_id ?? input.jobId,
      authorId: viewer ? viewer.id : "guest",
      authorHandle: viewer ? viewer.handle : guestCleanHandle,
      authorDisplayName: viewer ? viewer.displayName : guestDisplay,
      authorBadge: viewer ? viewer.badge : "fan",
      authorAvatarColor: viewer
        ? viewer.avatarColor
        : pickAvatarColor(guestCleanHandle),
      authorAvatarInitials: viewer
        ? viewer.avatarInitials
        : deriveInitials(guestDisplay, "GC"),
      caption: caption.slice(0, 320),
      tags,
      audioModeBadge,
      stageLabel,
      stageQr,
      artist,
      trackTitle,
      albumCoverUrl,
      videoUrl,
      rawVideoUrl,
      studioPreviewUrl,
      viralScore:
        input.viralScore ?? resolvedJob?.video_analysis.viral_score ?? 85,
      durationSec: input.durationSec ?? resolvedJob?.meta?.duration_sec,
      likedByUserIds: [],
      bookmarkedByUserIds: [],
      shareCount: 0,
      createdAt: new Date().toISOString(),
    };

    const nextPosts = [post, ...posts];
    writeJsonAtomic(postsFile, nextPosts);

    const usersById = new Map(users.map((u) => [u.id, u]));
    const commentCountByPostId = new Map<string, number>();
    for (const c of comments) {
      commentCountByPostId.set(
        c.postId,
        (commentCountByPostId.get(c.postId) ?? 0) + 1
      );
    }

    return enrichPost(post, usersById, commentCountByPostId, viewer);
  });
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf-8").toString("base64url");
}

function decodeCursor(cursor?: string | null): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf-8")
    ) as { offset?: unknown };
    if (
      typeof parsed.offset === "number" &&
      Number.isInteger(parsed.offset) &&
      parsed.offset >= 0
    ) {
      return parsed.offset;
    }
  } catch {
    const asNum = Number(cursor);
    if (Number.isInteger(asNum) && asNum >= 0) return asNum;
  }
  return 0;
}

export function getSocialFeed(params: {
  tab: FeedTab;
  cursor?: string | null;
  limit?: number;
  viewerUserId: string | null;
  focusPostId?: string | null;
}): {
  tab: FeedTab;
  posts: EnrichedSocialPost[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount: number;
} {
  const { users, posts, comments } = readAllEnsured();
  const usersById = new Map(users.map((u) => [u.id, u]));
  const viewer = params.viewerUserId
    ? usersById.get(params.viewerUserId) ?? null
    : null;

  const commentCountByPostId = new Map<string, number>();
  for (const c of comments) {
    commentCountByPostId.set(
      c.postId,
      (commentCountByPostId.get(c.postId) ?? 0) + 1
    );
  }

  let working = [...posts];

  if (params.tab === "following") {
    if (!viewer) {
      working = [];
    } else {
      const allowed = new Set([...viewer.followingUserIds, viewer.id]);
      working = working.filter((p) => allowed.has(p.authorId));
      working.sort((a, b) => {
        const timeDiff = b.createdAt.localeCompare(a.createdAt);
        if (timeDiff !== 0) return timeDiff;
        return a.id.localeCompare(b.id);
      });
    }
  } else if (params.tab === "trending") {
    const score = (p: SocialPostRecord) => {
      const cCount = commentCountByPostId.get(p.id) ?? 0;
      return (
        p.likedByUserIds.length * 3 +
        cCount * 4 +
        p.bookmarkedByUserIds.length * 3 +
        p.shareCount * 5 +
        p.viralScore * 0.5
      );
    };
    working.sort((a, b) => {
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      const timeDiff = b.createdAt.localeCompare(a.createdAt);
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });
  } else {
    // "foryou": newest first with mild engagement & following boost
    const now = Date.now();
    const forYouScore = (p: SocialPostRecord) => {
      const parsedMs = Date.parse(p.createdAt || "");
      const ageHours = Number.isFinite(parsedMs)
        ? Math.max(0, (now - parsedMs) / 3600_000)
        : 48;
      const recency = Math.max(0, 48 - ageHours) * 1.6;
      const cCount = commentCountByPostId.get(p.id) ?? 0;
      const engagement =
        p.likedByUserIds.length * 2 +
        cCount * 3 +
        p.bookmarkedByUserIds.length * 2 +
        p.shareCount * 1.5;
      const followBoost =
        viewer && viewer.followingUserIds.includes(p.authorId) ? 6 : 0;
      return recency + engagement + followBoost + p.viralScore * 0.25;
    };
    working.sort((a, b) => {
      const diff = forYouScore(b) - forYouScore(a);
      if (diff !== 0) return diff;
      const timeDiff = b.createdAt.localeCompare(a.createdAt);
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });
  }

  // Optional deep-link focus (?post=...) pins that post to index 0 consistently across pages
  if (params.focusPostId) {
    const idx = working.findIndex((p) => p.id === params.focusPostId);
    if (idx > 0) {
      const [pinned] = working.splice(idx, 1);
      working.unshift(pinned);
    } else if (idx === -1) {
      const fallbackPost = posts.find((p) => p.id === params.focusPostId);
      if (fallbackPost) {
        working.unshift(fallbackPost);
      }
    }
  }

  const limit = Math.max(1, Math.min(25, params.limit ?? 10));
  const offset = decodeCursor(params.cursor);
  const slice = working.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < working.length;

  return {
    tab: params.tab,
    posts: slice.map((p) =>
      enrichPost(p, usersById, commentCountByPostId, viewer)
    ),
    nextCursor: hasMore ? encodeCursor(nextOffset) : null,
    hasMore,
    totalCount: working.length,
  };
}

export async function togglePostLike(
  postId: string,
  userId: string
): Promise<{
  postId: string;
  liked: boolean;
  likeCount: number;
  likedPostIds: string[];
}> {
  return withSocialLock(() => {
    const { users, posts } = readAllEnsured();
    const { usersFile, postsFile } = getSocialPaths();

    const userIdx = users.findIndex((u) => u.id === userId);
    if (userIdx === -1) {
      throw new SocialError("Sign in required.", 401);
    }
    const postIdx = posts.findIndex((p) => p.id === postId);
    if (postIdx === -1) {
      throw new SocialError("Post not found.", 404);
    }

    const user = users[userIdx];
    const post = posts[postIdx];
    const currentlyLiked = post.likedByUserIds.includes(userId);

    const nextPostLikes = currentlyLiked
      ? post.likedByUserIds.filter((id) => id !== userId)
      : Array.from(new Set([...post.likedByUserIds, userId]));

    const nextUserLikes = currentlyLiked
      ? user.likedPostIds.filter((id) => id !== postId)
      : Array.from(new Set([...user.likedPostIds, postId]));

    posts[postIdx] = { ...post, likedByUserIds: nextPostLikes };
    users[userIdx] = { ...user, likedPostIds: nextUserLikes };

    writeJsonAtomic(postsFile, posts);
    writeJsonAtomic(usersFile, users);

    return {
      postId,
      liked: !currentlyLiked,
      likeCount: nextPostLikes.length,
      likedPostIds: nextUserLikes,
    };
  });
}

export async function togglePostBookmark(
  postId: string,
  userId: string
): Promise<{
  postId: string;
  bookmarked: boolean;
  bookmarkCount: number;
  bookmarkedPostIds: string[];
}> {
  return withSocialLock(() => {
    const { users, posts } = readAllEnsured();
    const { usersFile, postsFile } = getSocialPaths();

    const userIdx = users.findIndex((u) => u.id === userId);
    if (userIdx === -1) {
      throw new SocialError("Sign in required.", 401);
    }
    const postIdx = posts.findIndex((p) => p.id === postId);
    if (postIdx === -1) {
      throw new SocialError("Post not found.", 404);
    }

    const user = users[userIdx];
    const post = posts[postIdx];
    const currentlySaved = post.bookmarkedByUserIds.includes(userId);

    const nextPostBookmarks = currentlySaved
      ? post.bookmarkedByUserIds.filter((id) => id !== userId)
      : Array.from(new Set([...post.bookmarkedByUserIds, userId]));

    const nextUserBookmarks = currentlySaved
      ? user.bookmarkedPostIds.filter((id) => id !== postId)
      : Array.from(new Set([...user.bookmarkedPostIds, postId]));

    posts[postIdx] = { ...post, bookmarkedByUserIds: nextPostBookmarks };
    users[userIdx] = { ...user, bookmarkedPostIds: nextUserBookmarks };

    writeJsonAtomic(postsFile, posts);
    writeJsonAtomic(usersFile, users);

    return {
      postId,
      bookmarked: !currentlySaved,
      bookmarkCount: nextPostBookmarks.length,
      bookmarkedPostIds: nextUserBookmarks,
    };
  });
}

export function listPostComments(
  postId: string,
  viewerUserId: string | null
): { postId: string; comments: PublicSocialComment[]; commentCount: number } {
  const { posts, comments } = readAllEnsured();
  if (!posts.some((p) => p.id === postId)) {
    throw new SocialError("Post not found.", 404);
  }
  const matching = comments
    .filter((c) => c.postId === postId)
    .sort((a, b) => {
      const timeDiff = a.createdAt.localeCompare(b.createdAt);
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    })
    .map((c) => ({
      ...c,
      canDelete: Boolean(viewerUserId && c.authorId === viewerUserId),
    }));

  return {
    postId,
    comments: matching,
    commentCount: matching.length,
  };
}

export async function addPostComment(
  postId: string,
  userId: string,
  text: string,
  options?: { parentCommentId?: string }
): Promise<{
  postId: string;
  comment: PublicSocialComment;
  commentCount: number;
}> {
  return withSocialLock(() => {
    const { users, posts, comments } = readAllEnsured();
    const { commentsFile } = getSocialPaths();

    const user = users.find((u) => u.id === userId);
    if (!user) {
      throw new SocialError("Sign in required to comment.", 401);
    }
    if (!posts.some((p) => p.id === postId)) {
      throw new SocialError("Post not found.", 404);
    }

    const cleanText = sanitizeText(text);
    if (!cleanText) {
      throw new SocialError("Comment cannot be empty.", 400);
    }
    if (hasDangerousHtml(cleanText)) {
      throw new SocialError(
        "Comment contains disallowed HTML or script content.",
        400
      );
    }

    let resolvedParentCommentId: string | undefined;
    let resolvedReplyToHandle: string | undefined;

    const requestedParentId = options?.parentCommentId?.trim();
    if (requestedParentId) {
      const targetParent = comments.find(
        (c) => c.id === requestedParentId && c.postId === postId
      );
      if (!targetParent) {
        throw new SocialError("Parent comment not found.", 404);
      }

      // Always tag the handle of the exact comment being replied to
      resolvedReplyToHandle = targetParent.authorHandle;

      // Flatten replies-to-replies cleanly to the root parent comment (max 2-level thread)
      if (targetParent.parentCommentId) {
        const rootParent = comments.find(
          (c) =>
            c.id === targetParent.parentCommentId && c.postId === postId
        );
        resolvedParentCommentId = rootParent
          ? rootParent.id
          : targetParent.id;
      } else {
        resolvedParentCommentId = targetParent.id;
      }
    }

    const record: SocialCommentRecord = {
      id: `cmt_${crypto.randomBytes(5).toString("hex")}`,
      postId,
      authorId: user.id,
      authorHandle: user.handle,
      authorDisplayName: user.displayName,
      authorBadge: user.badge,
      authorAvatarColor: user.avatarColor,
      authorAvatarInitials: user.avatarInitials,
      text: cleanText.slice(0, 280),
      ...(resolvedParentCommentId
        ? {
            parentCommentId: resolvedParentCommentId,
            replyToHandle: resolvedReplyToHandle,
          }
        : {}),
      createdAt: new Date().toISOString(),
    };

    const nextComments = [...comments, record];
    writeJsonAtomic(commentsFile, nextComments);

    const commentCount = nextComments.filter((c) => c.postId === postId).length;
    return {
      postId,
      comment: { ...record, canDelete: true },
      commentCount,
    };
  });
}

export async function deletePostComment(
  postId: string,
  commentId: string,
  userId: string
): Promise<{
  postId: string;
  deletedId: string;
  deletedIds: string[];
  commentCount: number;
}> {
  return withSocialLock(() => {
    const { users, posts, comments } = readAllEnsured();
    const { commentsFile } = getSocialPaths();

    if (!users.some((u) => u.id === userId)) {
      throw new SocialError("Sign in required to delete a comment.", 401);
    }

    if (!posts.some((p) => p.id === postId)) {
      throw new SocialError("Post not found.", 404);
    }

    const idx = comments.findIndex(
      (c) => c.id === commentId && c.postId === postId
    );
    if (idx === -1) {
      throw new SocialError("Comment not found.", 404);
    }
    if (comments[idx].authorId !== userId) {
      throw new SocialError("You can only delete your own comments.", 403);
    }

    // Cascade-delete any child replies attached to this parent comment so no orphans remain
    const deletedIds = comments
      .filter(
        (c) =>
          c.postId === postId &&
          (c.id === commentId || c.parentCommentId === commentId)
      )
      .map((c) => c.id);
    const deletedSet = new Set(deletedIds);

    const nextComments = comments.filter((c) => !deletedSet.has(c.id));
    writeJsonAtomic(commentsFile, nextComments);

    const commentCount = nextComments.filter((c) => c.postId === postId).length;
    return {
      postId,
      deletedId: commentId,
      deletedIds,
      commentCount,
    };
  });
}

export async function toggleFollowUser(
  targetUserId: string,
  viewerUserId: string
): Promise<{
  targetUserId: string;
  following: boolean;
  followerCount: number;
  followingUserIds: string[];
}> {
  return withSocialLock(() => {
    const { users } = readAllEnsured();
    const { usersFile } = getSocialPaths();

    const viewerIdx = users.findIndex((u) => u.id === viewerUserId);
    if (viewerIdx === -1) {
      throw new SocialError("Sign in required to follow creators.", 401);
    }
    if (targetUserId === viewerUserId) {
      throw new SocialError("You cannot follow your own account.", 400);
    }
    const target = users.find((u) => u.id === targetUserId);
    if (!target) {
      throw new SocialError("Creator account not found.", 404);
    }

    const viewer = users[viewerIdx];
    const currentlyFollowing = viewer.followingUserIds.includes(targetUserId);
    const nextFollowing = currentlyFollowing
      ? viewer.followingUserIds.filter((id) => id !== targetUserId)
      : Array.from(new Set([...viewer.followingUserIds, targetUserId]));

    users[viewerIdx] = { ...viewer, followingUserIds: nextFollowing };
    writeJsonAtomic(usersFile, users);

    const followerCount = users.filter((u) =>
      u.followingUserIds.includes(targetUserId)
    ).length;

    return {
      targetUserId,
      following: !currentlyFollowing,
      followerCount,
      followingUserIds: nextFollowing,
    };
  });
}

export async function incrementPostShare(postId: string): Promise<{
  postId: string;
  shareCount: number;
  shareUrl: string;
}> {
  return withSocialLock(() => {
    const { posts } = readAllEnsured();
    const { postsFile } = getSocialPaths();

    const idx = posts.findIndex((p) => p.id === postId);
    if (idx === -1) {
      throw new SocialError("Post not found.", 404);
    }

    const nextShareCount = posts[idx].shareCount + 1;
    posts[idx] = { ...posts[idx], shareCount: nextShareCount };
    writeJsonAtomic(postsFile, posts);

    return {
      postId,
      shareCount: nextShareCount,
      shareUrl: `/?planet=feed&post=${encodeURIComponent(postId)}`,
    };
  });
}
