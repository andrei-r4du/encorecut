import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const ENV_LOCAL_PATH = path.join(ROOT, ".env.local");
const SOCIAL_DIR = path.join(ROOT, "data", "runtime", "social");
const USERS_FILE = path.join(SOCIAL_DIR, "users.json");
const POSTS_FILE = path.join(SOCIAL_DIR, "posts.json");
const COMMENTS_FILE = path.join(SOCIAL_DIR, "comments.json");

const DEMO_PASSWORD =
  process.env.NODE_ENV === "production"
    ? null
    : process.env.ENCORECUT_DEMO_PASSWORD?.trim() || "encore2027";

function hashRandomPassword() {
  return hashPasswordScrypt(crypto.randomBytes(32).toString("hex"));
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmpFile, filePath);
  } finally {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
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
  try {
    fs.writeFileSync(tmpPath, updated, "utf-8");
    fs.renameSync(tmpPath, envPath);
  } finally {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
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
  const demoAccountHash = DEMO_PASSWORD
    ? hashPasswordScrypt(DEMO_PASSWORD)
    : hashRandomPassword();

  const users = [
    {
      id: "usr_alex_frontrow",
      handle: "alex_frontrow",
      displayName: "Alex Rivera",
      badge: "creator",
      bio: "Front-row concert videographer • 9:16 live audio rescue & late-night encore cuts.",
      avatarColor: "#D9FF00",
      avatarInitials: "AR",
      passwordHash: demoAccountHash,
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
      passwordHash: hashRandomPassword(),
      isDemoAccount: false,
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
      passwordHash: hashRandomPassword(),
      isDemoAccount: false,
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
      passwordHash: hashRandomPassword(),
      isDemoAccount: false,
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
      passwordHash: hashRandomPassword(),
      isDemoAccount: false,
      likedPostIds: ["post_seed_motans", "post_seed_encore"],
      bookmarkedPostIds: ["post_seed_motans"],
      followingUserIds: ["usr_alex_frontrow", "usr_mara_sound"],
      createdAt: new Date(nowMs - 10 * 24 * 3600_000).toISOString(),
    },
  ];

  const posts = [
    {
      id: "post_seed_motans",
      jobId: "clip_show_01_coldplay-viva-la-vida",
      authorId: "usr_alex_frontrow",
      authorHandle: "alex_frontrow",
      authorDisplayName: "Alex Rivera",
      authorBadge: "creator",
      authorAvatarColor: "#D9FF00",
      authorAvatarInitials: "AR",
      caption:
        "Wembley Stadium chorus hit so hard my phone mic clipped — studio sync saved the entire Viva La Vida drop.",
      tags: ["wembley", "coldplay", "vivalavida", "studiosync"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Wembley Stadium · Front Pit (Cam 1)",
      stageQr: "main_stage",
      artist: "Coldplay",
      trackTitle: "Viva La Vida",
      videoUrl: "/api/media/reels/clip_show_01_coldplay-viva-la-vida.mp4",
      rawVideoUrl: "/api/media/raw/coldplay-viva-la-vida-raw.mp4",
      studioPreviewUrl: "/api/media/previews/coldplay-viva-la-vida.mp3",
      viralScore: 97,
      durationSec: 20.6,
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
      jobId: "clip_show_04_dua-lipa-houdini",
      authorId: "usr_mara_sound",
      authorHandle: "mara_sound",
      authorDisplayName: "Mara Ionescu",
      authorBadge: "creator",
      authorAvatarColor: "#00E5FF",
      authorAvatarInitials: "MI",
      caption:
        "NOS Alive lasers + clean studio master with 12% crowd energy underneath. Hit A/B to hear the difference.",
      tags: ["nosalive", "dualipa", "houdini", "liveset"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "NOS Alive · Lisbon",
      stageQr: "arena_stage",
      artist: "Dua Lipa",
      trackTitle: "Houdini",
      videoUrl: "/api/media/reels/clip_show_04_dua-lipa-houdini.mp4",
      rawVideoUrl: "/api/media/raw/dua-lipa-houdini-raw.mp4",
      studioPreviewUrl: "/api/media/previews/dua-lipa-houdini.mp3",
      viralScore: 95,
      durationSec: 25.7,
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
      jobId: "clip_show_11_metallica-one",
      authorId: "usr_theo_pitcam",
      authorHandle: "theo_pitcam",
      authorDisplayName: "Theo Muresan",
      authorBadge: "fan",
      authorAvatarColor: "#FF4D1C",
      authorAvatarInitials: "TM",
      caption:
        "Madrid 360° stadium went completely nuclear on Metallica's One intro with crimson pyros.",
      tags: ["madrid", "metallica", "one", "stadium"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Civitas Metropolitano · Madrid",
      stageQr: "side_stage",
      artist: "Metallica",
      trackTitle: "One",
      videoUrl: "/api/media/reels/clip_show_11_metallica-one.mp4",
      rawVideoUrl: "/api/media/raw/metallica-one-raw.mp4",
      studioPreviewUrl: "/api/media/previews/metallica-one.mp3",
      viralScore: 96,
      durationSec: 27.5,
      likedByUserIds: ["usr_alex_frontrow", "usr_mara_sound"],
      bookmarkedByUserIds: ["usr_theo_pitcam"],
      shareCount: 19,
      createdAt: new Date(nowMs - 52 * 60_000).toISOString(),
    },
    {
      id: "post_seed_swae",
      jobId: "clip_show_03_oasis-wonderwall",
      authorId: "usr_elena_night",
      authorHandle: "elena_night",
      authorDisplayName: "Elena Kovacs",
      authorBadge: "fan",
      authorAvatarColor: "#FF2A85",
      authorAvatarInitials: "EK",
      caption:
        "90,000 voices at Wembley singing Wonderwall word for word under the stadium lights.",
      tags: ["wembley", "oasis", "wonderwall", "singalong"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Wembley Stadium · London",
      stageQr: "main_stage",
      artist: "Oasis",
      trackTitle: "Wonderwall",
      videoUrl: "/api/media/reels/clip_show_03_oasis-wonderwall.mp4",
      rawVideoUrl: "/api/media/raw/oasis-wonderwall-raw.mp4",
      studioPreviewUrl: "/api/media/previews/oasis-wonderwall.mp3",
      viralScore: 96,
      durationSec: 27.4,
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
      jobId: "clip_show_06_queen-bohemian-rhapsody",
      authorId: "usr_the_motans",
      authorHandle: "themotans_live",
      authorDisplayName: "Tokyo Dome Live",
      authorBadge: "artist",
      authorAvatarColor: "#FBBF24",
      authorAvatarInitials: "TD",
      caption:
        "Tokyo Dome went completely silent for Bohemian Rhapsody — studio piano phase-lock hit every single note.",
      tags: ["tokyodome", "queen", "bohemianrhapsody", "encore"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Tokyo Dome · Japan",
      stageQr: "main_stage",
      artist: "Queen",
      trackTitle: "Bohemian Rhapsody",
      videoUrl: "/api/media/reels/clip_show_06_queen-bohemian-rhapsody.mp4",
      rawVideoUrl: "/api/media/raw/queen-bohemian-rhapsody-raw.mp4",
      studioPreviewUrl: "/api/media/previews/queen-bohemian-rhapsody.mp3",
      viralScore: 95,
      durationSec: 27.1,
      likedByUserIds: ["usr_theo_pitcam", "usr_the_motans"],
      bookmarkedByUserIds: ["usr_elena_night"],
      shareCount: 7,
      createdAt: new Date(nowMs - 110 * 60_000).toISOString(),
    },
    {
      id: "post_seed_arena_late",
      jobId: "clip_show_09_coldplay-clocks",
      authorId: "usr_mara_sound",
      authorHandle: "mara_sound",
      authorDisplayName: "Mara Ionescu",
      authorBadge: "creator",
      authorAvatarColor: "#00E5FF",
      authorAvatarInitials: "MI",
      caption:
        "Emerald Wembley laser sequence on Clocks — crisp studio master with zero phone clipping.",
      tags: ["wembley", "coldplay", "clocks", "lasers"],
      audioModeBadge: "STUDIO MASTER",
      stageLabel: "Wembley Stadium · London",
      stageQr: "main_stage",
      artist: "Coldplay",
      trackTitle: "Clocks",
      videoUrl: "/api/media/reels/clip_show_09_coldplay-clocks.mp4",
      rawVideoUrl: "/api/media/raw/coldplay-clocks-raw.mp4",
      studioPreviewUrl: "/api/media/previews/coldplay-clocks.mp3",
      viralScore: 93,
      durationSec: 22.5,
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
