import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const ENV_LOCAL_PATH = path.join(ROOT, ".env.local");
const SOCIAL_DIR = path.join(ROOT, "data", "runtime", "social");
const USERS_FILE = path.join(SOCIAL_DIR, "users.json");
const POSTS_FILE = path.join(SOCIAL_DIR, "posts.json");
const COMMENTS_FILE = path.join(SOCIAL_DIR, "comments.json");

const DEMO_PASSWORD = "encore2027";

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmpFile, filePath);
}

function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 })
    .toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function ensureAuthSessionSecretInEnvLocal(envPath = ENV_LOCAL_PATH) {
  let existing = "";
  if (fs.existsSync(envPath)) {
    existing = fs.readFileSync(envPath, "utf-8");
    const match = existing.match(/^\s*AUTH_SESSION_SECRET\s*=\s*(.+)\s*$/m);
    if (match && match[1].trim().replace(/^["']|["']$/g, "").length >= 16) {
      return { created: false };
    }
  }

  const secret = crypto.randomBytes(32).toString("hex");
  const separator =
    existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  const updated = `${existing}${separator}AUTH_SESSION_SECRET=${secret}\n`;
  const tmpPath = `${envPath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, updated, "utf-8");
  fs.renameSync(tmpPath, envPath);
  return { created: true };
}

export function seedCommunitySocial({ ifNeeded = false } = {}) {
  const envResult = ensureAuthSessionSecretInEnvLocal();

  const alreadyPresent =
    fs.existsSync(USERS_FILE) &&
    fs.existsSync(POSTS_FILE) &&
    fs.existsSync(COMMENTS_FILE);

  if (ifNeeded && alreadyPresent) {
    return {
      seeded: false,
      secretCreated: envResult.created,
    };
  }

  const nowMs = Date.now();
  const defaultHash = hashPasswordScrypt(DEMO_PASSWORD);

  const users = [
    {
      id: "usr_alex_frontrow",
      handle: "alex_frontrow",
      displayName: "Alex Rivera",
      badge: "creator",
      bio: "Front-row concert videographer • 9:16 live audio rescue & late-night encore cuts.",
      avatarColor: "#D9FF00",
      avatarInitials: "AR",
      passwordHash: defaultHash,
      isDemoAccount: true,
      likedPostIds: ["post_seed_inna", "post_seed_uzi", "post_seed_swae"],
      bookmarkedPostIds: ["post_seed_inna", "post_seed_swae"],
      followingUserIds: ["usr_mara_sound", "usr_theo_pitcam", "usr_the_motans"],
      createdAt: new Date(nowMs - 7 * 24 * 3600_000).toISOString(),
    },
    {
      id: "usr_mara_sound",
      handle: "mara_sound",
      displayName: "Mara Ionescu",
      badge: "creator",
      bio: "Live sound engineer & Arena Stage visual shooter.",
      avatarColor: "#00E5FF",
      avatarInitials: "MI",
      passwordHash: defaultHash,
      likedPostIds: ["post_seed_motans", "post_seed_uzi", "post_seed_swae"],
      bookmarkedPostIds: ["post_seed_motans"],
      followingUserIds: ["usr_alex_frontrow", "usr_theo_pitcam"],
      createdAt: new Date(nowMs - 6 * 24 * 3600_000).toISOString(),
    },
    {
      id: "usr_theo_pitcam",
      handle: "theo_pitcam",
      displayName: "Theo Muresan",
      badge: "fan",
      bio: "Mosh-pit barricade footage. Loud drops only.",
      avatarColor: "#FF4D1C",
      avatarInitials: "TM",
      passwordHash: defaultHash,
      likedPostIds: ["post_seed_motans", "post_seed_inna", "post_seed_encore"],
      bookmarkedPostIds: ["post_seed_uzi"],
      followingUserIds: ["usr_alex_frontrow", "usr_elena_night"],
      createdAt: new Date(nowMs - 5 * 24 * 3600_000).toISOString(),
    },
    {
      id: "usr_elena_night",
      handle: "elena_night",
      displayName: "Elena Kovacs",
      badge: "fan",
      bio: "Chasing golden-hour sets and midnight synth vocals.",
      avatarColor: "#FF2A85",
      avatarInitials: "EK",
      passwordHash: defaultHash,
      likedPostIds: ["post_seed_motans", "post_seed_inna", "post_seed_swae"],
      bookmarkedPostIds: ["post_seed_motans", "post_seed_encore"],
      followingUserIds: ["usr_mara_sound", "usr_the_motans"],
      createdAt: new Date(nowMs - 4 * 24 * 3600_000).toISOString(),
    },
    {
      id: "usr_the_motans",
      handle: "themotans_live",
      displayName: "The Motans Live",
      badge: "artist",
      bio: "Official live tour moments & fan multi-angle highlights.",
      avatarColor: "#FBBF24",
      avatarInitials: "TM",
      passwordHash: defaultHash,
      likedPostIds: ["post_seed_motans", "post_seed_encore"],
      bookmarkedPostIds: ["post_seed_motans"],
      followingUserIds: ["usr_alex_frontrow", "usr_mara_sound"],
      createdAt: new Date(nowMs - 10 * 24 * 3600_000).toISOString(),
    },
  ];

  const posts = [
    {
      id: "post_seed_motans",
      jobId: "clip_9f2a1",
      authorId: "usr_alex_frontrow",
      authorHandle: "alex_frontrow",
      authorDisplayName: "Alex Rivera",
      authorBadge: "creator",
      authorAvatarColor: "#D9FF00",
      authorAvatarInitials: "AR",
      caption:
        "Main Stage chorus hit so hard my phone mic clipped — studio sync saved the entire drop.",
      tags: ["mainstage", "themotans", "weekend", "studiosync"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Main Stage",
      stageQr: "main_stage",
      artist: "The Motans",
      trackTitle: "Weekend",
      videoUrl: "/api/media/reels/clip_seed_motans.mp4",
      rawVideoUrl: "/api/media/raw/the-motans-raw.mp4",
      studioPreviewUrl: "/api/media/previews/the-motans.mp3",
      viralScore: 95,
      durationSec: 12.6,
      likedByUserIds: [
        "usr_mara_sound",
        "usr_theo_pitcam",
        "usr_elena_night",
        "usr_the_motans",
      ],
      bookmarkedByUserIds: [
        "usr_mara_sound",
        "usr_elena_night",
        "usr_the_motans",
      ],
      shareCount: 14,
      createdAt: new Date(nowMs - 18 * 60_000).toISOString(),
    },
    {
      id: "post_seed_inna",
      jobId: "clip_3b4c2",
      authorId: "usr_mara_sound",
      authorHandle: "mara_sound",
      authorDisplayName: "Mara Ionescu",
      authorBadge: "creator",
      authorAvatarColor: "#00E5FF",
      authorAvatarInitials: "MI",
      caption:
        "Arena Stage lasers + clean studio master with 14% crowd energy underneath. Hit A/B to hear the difference.",
      tags: ["arenastage", "inna", "hot", "liveset"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Arena Stage",
      stageQr: "arena_stage",
      artist: "INNA",
      trackTitle: "Hot",
      videoUrl: "/api/media/reels/clip_seed_inna.mp4",
      rawVideoUrl: "/api/media/raw/inna-raw.mp4",
      studioPreviewUrl: "/api/media/previews/inna.mp3",
      viralScore: 92,
      durationSec: 12.6,
      likedByUserIds: [
        "usr_alex_frontrow",
        "usr_theo_pitcam",
        "usr_elena_night",
      ],
      bookmarkedByUserIds: ["usr_alex_frontrow"],
      shareCount: 11,
      createdAt: new Date(nowMs - 34 * 60_000).toISOString(),
    },
    {
      id: "post_seed_uzi",
      jobId: "clip_7d8e3",
      authorId: "usr_theo_pitcam",
      authorHandle: "theo_pitcam",
      authorDisplayName: "Theo Muresan",
      authorBadge: "fan",
      authorAvatarColor: "#FF4D1C",
      authorAvatarInitials: "TM",
      caption:
        "Side Stage went completely nuclear on the Just Wanna Rock drop. Pure barricade POV.",
      tags: ["sidestage", "liluzivert", "justwannarock", "barricade"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Side Stage",
      stageQr: "side_stage",
      artist: "Lil Uzi Vert",
      trackTitle: "Just Wanna Rock",
      videoUrl: "/api/media/reels/clip_seed_uzi.mp4",
      rawVideoUrl: "/api/media/raw/lil-uzi-vert-raw.mp4",
      studioPreviewUrl: "/api/media/previews/lil-uzi-vert.mp3",
      viralScore: 96,
      durationSec: 12.6,
      likedByUserIds: ["usr_alex_frontrow", "usr_mara_sound"],
      bookmarkedByUserIds: ["usr_theo_pitcam"],
      shareCount: 19,
      createdAt: new Date(nowMs - 52 * 60_000).toISOString(),
    },
    {
      id: "post_seed_swae",
      jobId: "clip_8e1a4",
      authorId: "usr_elena_night",
      authorHandle: "elena_night",
      authorDisplayName: "Elena Kovacs",
      authorBadge: "fan",
      authorAvatarColor: "#FF2A85",
      authorAvatarInitials: "EK",
      caption:
        "Whole crowd singing Sunflower word for word under the midnight lights.",
      tags: ["mainstage", "swaelee", "sunflower", "singalong"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Main Stage",
      stageQr: "main_stage",
      artist: "Swae Lee",
      trackTitle: "Sunflower",
      videoUrl: "/api/media/reels/clip_seed_swae.mp4",
      rawVideoUrl: "/api/media/raw/swae-lee-raw.mp4",
      studioPreviewUrl: "/api/media/previews/swae-lee.mp3",
      viralScore: 89,
      durationSec: 12.6,
      likedByUserIds: [
        "usr_alex_frontrow",
        "usr_mara_sound",
        "usr_elena_night",
      ],
      bookmarkedByUserIds: ["usr_alex_frontrow"],
      shareCount: 9,
      createdAt: new Date(nowMs - 78 * 60_000).toISOString(),
    },
    {
      id: "post_seed_encore",
      jobId: "clip_1a9c5",
      authorId: "usr_the_motans",
      authorHandle: "themotans_live",
      authorDisplayName: "The Motans Live",
      authorBadge: "artist",
      authorAvatarColor: "#FBBF24",
      authorAvatarInitials: "TM",
      caption:
        "Kept the raw crowd vocals on this encore take — just cleaned the sub-bass rumble and phone harshness.",
      tags: ["mainstage", "themotans", "rawmic", "encore"],
      audioModeBadge: "RAW MIC",
      stageLabel: "Main Stage",
      stageQr: "main_stage",
      artist: "The Motans",
      trackTitle: "Weekend",
      videoUrl: "/api/media/reels/clip_seed_motans.mp4",
      rawVideoUrl: "/api/media/raw/the-motans-raw.mp4",
      studioPreviewUrl: "/api/media/previews/the-motans.mp3",
      viralScore: 88,
      durationSec: 12.6,
      likedByUserIds: ["usr_theo_pitcam", "usr_the_motans"],
      bookmarkedByUserIds: ["usr_elena_night"],
      shareCount: 7,
      createdAt: new Date(nowMs - 110 * 60_000).toISOString(),
    },
    {
      id: "post_seed_arena_late",
      authorId: "usr_mara_sound",
      authorHandle: "mara_sound",
      authorDisplayName: "Mara Ionescu",
      authorBadge: "creator",
      authorAvatarColor: "#00E5FF",
      authorAvatarInitials: "MI",
      caption:
        "Late-night strobe sequence from soundboard row — zero distortion after mastering.",
      tags: ["arenastage", "inna", "soundboard", "afterhours"],
      audioModeBadge: "RAW MIC",
      stageLabel: "Arena Stage",
      stageQr: "arena_stage",
      artist: "INNA",
      trackTitle: "Hot",
      videoUrl: "/api/media/reels/clip_seed_inna.mp4",
      rawVideoUrl: "/api/media/raw/inna-raw.mp4",
      studioPreviewUrl: "/api/media/previews/inna.mp3",
      viralScore: 84,
      durationSec: 12.6,
      likedByUserIds: ["usr_alex_frontrow"],
      bookmarkedByUserIds: [],
      shareCount: 4,
      createdAt: new Date(nowMs - 150 * 60_000).toISOString(),
    },
  ];

  const comments = [
    {
      id: "cmt_seed_1",
      postId: "post_seed_motans",
      authorId: "usr_mara_sound",
      authorHandle: "mara_sound",
      authorDisplayName: "Mara Ionescu",
      authorBadge: "creator",
      authorAvatarColor: "#00E5FF",
      authorAvatarInitials: "MI",
      text: "The phase lock on that chorus drop is spotless — sounds straight off the board.",
      createdAt: new Date(nowMs - 14 * 60_000).toISOString(),
    },
    {
      id: "cmt_seed_1_reply_1",
      postId: "post_seed_motans",
      parentCommentId: "cmt_seed_1",
      replyToHandle: "mara_sound",
      authorId: "usr_alex_frontrow",
      authorHandle: "alex_frontrow",
      authorDisplayName: "Alex Rivera",
      authorBadge: "creator",
      authorAvatarColor: "#D9FF00",
      authorAvatarInitials: "AR",
      text: "Appreciate it! Blended 14% crowd bed so the barricade singalong still cuts through.",
      createdAt: new Date(nowMs - 11 * 60_000).toISOString(),
    },
    {
      id: "cmt_seed_2",
      postId: "post_seed_motans",
      authorId: "usr_the_motans",
      authorHandle: "themotans_live",
      authorDisplayName: "The Motans Live",
      authorBadge: "artist",
      authorAvatarColor: "#FBBF24",
      authorAvatarInitials: "TM",
      text: "Incredible energy from the front row tonight!",
      createdAt: new Date(nowMs - 9 * 60_000).toISOString(),
    },
    {
      id: "cmt_seed_3",
      postId: "post_seed_inna",
      authorId: "usr_alex_frontrow",
      authorHandle: "alex_frontrow",
      authorDisplayName: "Alex Rivera",
      authorBadge: "creator",
      authorAvatarColor: "#D9FF00",
      authorAvatarInitials: "AR",
      text: "14% crowd ambience is the sweet spot. You still feel the room without the distortion.",
      createdAt: new Date(nowMs - 22 * 60_000).toISOString(),
    },
    {
      id: "cmt_seed_3_reply_1",
      postId: "post_seed_inna",
      parentCommentId: "cmt_seed_3",
      replyToHandle: "alex_frontrow",
      authorId: "usr_mara_sound",
      authorHandle: "mara_sound",
      authorDisplayName: "Mara Ionescu",
      authorBadge: "creator",
      authorAvatarColor: "#00E5FF",
      authorAvatarInitials: "MI",
      text: "100% — any lower and it feels sterile, any higher and the PA slapback creeps back in.",
      createdAt: new Date(nowMs - 17 * 60_000).toISOString(),
    },
    {
      id: "cmt_seed_4",
      postId: "post_seed_uzi",
      authorId: "usr_elena_night",
      authorHandle: "elena_night",
      authorDisplayName: "Elena Kovacs",
      authorBadge: "fan",
      authorAvatarColor: "#FF2A85",
      authorAvatarInitials: "EK",
      text: "I was three rows behind you when that bass hit — unreal angle.",
      createdAt: new Date(nowMs - 38 * 60_000).toISOString(),
    },
    {
      id: "cmt_seed_5",
      postId: "post_seed_swae",
      authorId: "usr_theo_pitcam",
      authorHandle: "theo_pitcam",
      authorDisplayName: "Theo Muresan",
      authorBadge: "fan",
      authorAvatarColor: "#FF4D1C",
      authorAvatarInitials: "TM",
      text: "Best singalong moment of the night hands down.",
      createdAt: new Date(nowMs - 61 * 60_000).toISOString(),
    },
  ];

  writeJsonAtomic(USERS_FILE, users);
  writeJsonAtomic(POSTS_FILE, posts);
  writeJsonAtomic(COMMENTS_FILE, comments);

  return {
    seeded: true,
    secretCreated: envResult.created,
    usersCount: users.length,
    postsCount: posts.length,
    commentsCount: comments.length,
  };
}
