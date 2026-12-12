import { z } from "zod";

export const UserBadgeSchema = z.enum(["fan", "artist", "creator"]);
export type UserBadge = z.infer<typeof UserBadgeSchema>;

export const AudioModeBadgeSchema = z.enum(["RAW MIC", "STUDIO MASTER"]);
export type AudioModeBadge = z.infer<typeof AudioModeBadgeSchema>;

export const FeedTabSchema = z.enum(["foryou", "following", "trending"]);
export type FeedTab = z.infer<typeof FeedTabSchema>;

export const HANDLE_REGEX = /^[a-z0-9_]{3,24}$/;

const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const DANGEROUS_HTML_REGEX =
  /<\s*\/?\s*(?:script|iframe|object|embed|style|link|meta|base|form)\b|<\s*[a-z][^>]*\bon[a-z]+\s*=|\b(?:javascript|vbscript)\s*:/i;

export function sanitizeText(raw: string): string {
  return raw.replace(CONTROL_CHARS_REGEX, "").trim();
}

export function hasDangerousHtml(raw: string): boolean {
  return DANGEROUS_HTML_REGEX.test(raw);
}

export function isSafeMediaUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > 1024) return false;
  if (/[\u0000-\u001F\u007F\s\\]/.test(value)) return false;

  if (value.startsWith("/api/media/") || value.startsWith("/seed/")) {
    if (value.startsWith("//") || value.includes("..")) return false;
    try {
      const decoded = decodeURIComponent(value);
      if (decoded.includes("..") || decoded.includes("\\")) return false;
    } catch {
      return false;
    }
    return true;
  }

  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export const SafeMediaUrlSchema = z
  .string()
  .trim()
  .min(1, "Media URL cannot be empty.")
  .max(1024, "Media URL is too long.")
  .refine(isSafeMediaUrl, {
    message:
      "Media URL must be a safe local /api/media/ or /seed/ path or an http(s) URL.",
  });

function safeTextField(options: {
  min?: number;
  max: number;
  minMessage?: string;
  maxMessage?: string;
}) {
  let schema = z
    .string()
    .transform(sanitizeText)
    .refine((val) => !hasDangerousHtml(val), {
      message: "Input contains disallowed HTML or script content.",
    });

  if (options.min && options.min > 0) {
    schema = schema.refine((val) => val.length >= options.min!, {
      message:
        options.minMessage || `Must be at least ${options.min} characters.`,
    });
  }

  return schema.refine((val) => val.length <= options.max, {
    message:
      options.maxMessage || `Must be at most ${options.max} characters.`,
  });
}

export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, "").toLowerCase();
}

export function deriveInitials(displayName: string, fallback = "EC"): string {
  const parts = displayName
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

export const AVATAR_PALETTE = [
  "#D9FF00",
  "#00E5FF",
  "#FF4D1C",
  "#FF2A85",
  "#FBBF24",
  "#34D399",
] as const;

export function pickAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export const SocialUserRecordSchema = z.object({
  id: z.string().min(1),
  handle: z.string().regex(HANDLE_REGEX),
  displayName: z.string().min(1).max(48),
  badge: UserBadgeSchema.default("fan"),
  bio: z.string().max(180).default(""),
  avatarColor: z.string().min(4).max(16),
  avatarInitials: z.string().min(1).max(3),
  passwordHash: z.string().min(16),
  isDemoAccount: z.boolean().optional(),
  likedPostIds: z.array(z.string()).default([]),
  bookmarkedPostIds: z.array(z.string()).default([]),
  followingUserIds: z.array(z.string()).default([]),
  createdAt: z.string().min(1),
});

export type SocialUserRecord = z.infer<typeof SocialUserRecordSchema>;

export interface PublicSocialUser {
  id: string;
  handle: string;
  displayName: string;
  badge: UserBadge;
  bio: string;
  avatarColor: string;
  avatarInitials: string;
  isDemoAccount?: boolean;
  followerCount: number;
  followingCount: number;
  postCount: number;
  createdAt: string;
}

export const SocialPostRecordSchema = z.object({
  id: z.string().min(1),
  jobId: z.string().optional(),
  authorId: z.string().min(1),
  authorHandle: z.string().min(1),
  authorDisplayName: z.string().min(1),
  authorBadge: UserBadgeSchema.default("fan"),
  authorAvatarColor: z.string().min(4).max(16),
  authorAvatarInitials: z.string().min(1).max(3),
  caption: z.string().max(320),
  tags: z.array(z.string().min(1).max(40)).max(8).default([]),
  audioModeBadge: AudioModeBadgeSchema.default("STUDIO MASTER"),
  stageLabel: z.string().default("Main Stage"),
  stageQr: z.string().default("main_stage"),
  artist: z.string().min(1),
  trackTitle: z.string().min(1),
  albumCoverUrl: z.string().optional(),
  videoUrl: z.string().min(1),
  rawVideoUrl: z.string().optional(),
  studioPreviewUrl: z.string().optional(),
  viralScore: z.number().min(0).max(100).default(85),
  durationSec: z.number().min(0).optional(),
  likedByUserIds: z.array(z.string()).default([]),
  bookmarkedByUserIds: z.array(z.string()).default([]),
  shareCount: z.number().int().min(0).default(0),
  createdAt: z.string().min(1),
});

export type SocialPostRecord = z.infer<typeof SocialPostRecordSchema>;

export interface EnrichedSocialPost {
  id: string;
  jobId?: string;
  author: {
    id: string;
    handle: string;
    displayName: string;
    badge: UserBadge;
    avatarColor: string;
    avatarInitials: string;
    isGuest: boolean;
  };
  caption: string;
  tags: string[];
  audioModeBadge: AudioModeBadge;
  stageLabel: string;
  stageQr: string;
  artist: string;
  trackTitle: string;
  albumCoverUrl?: string;
  videoUrl: string;
  rawVideoUrl?: string;
  studioPreviewUrl?: string;
  viralScore: number;
  durationSec?: number;
  likeCount: number;
  commentCount: number;
  bookmarkCount: number;
  shareCount: number;
  viewerHasLiked: boolean;
  viewerHasBookmarked: boolean;
  viewerIsFollowing: boolean;
  shareUrl: string;
  createdAt: string;
}

export const SocialCommentRecordSchema = z.object({
  id: z.string().min(1),
  postId: z.string().min(1),
  authorId: z.string().min(1),
  authorHandle: z.string().min(1),
  authorDisplayName: z.string().min(1),
  authorBadge: UserBadgeSchema.default("fan"),
  authorAvatarColor: z.string().min(4).max(16),
  authorAvatarInitials: z.string().min(1).max(3),
  text: z.string().min(1).max(280),
  parentCommentId: z.string().min(1).optional(),
  replyToHandle: z.string().min(1).optional(),
  createdAt: z.string().min(1),
});

export type SocialCommentRecord = z.infer<typeof SocialCommentRecordSchema>;

export interface PublicSocialComment extends SocialCommentRecord {
  canDelete: boolean;
}

export const RegisterBodySchema = z.object({
  handle: z
    .string()
    .transform(normalizeHandle)
    .pipe(
      z
        .string()
        .regex(
          HANDLE_REGEX,
          "Handle must be 3–24 lowercase letters, numbers, or underscores."
        )
    ),
  displayName: safeTextField({
    min: 1,
    max: 48,
    minMessage: "Display name is required.",
    maxMessage: "Display name must be at most 48 characters.",
  }),
  password: z
    .string()
    .min(6, "Password must be at least 6 characters.")
    .max(128, "Password must be at most 128 characters."),
  badge: UserBadgeSchema.optional().default("fan"),
  bio: safeTextField({
    max: 180,
    maxMessage: "Bio must be at most 180 characters.",
  })
    .optional()
    .default(""),
});

export const DemoLoginBodySchema = z.object({
  demo: z.literal(true),
  handle: z.string().trim().max(32).optional(),
});

export const CredentialLoginBodySchema = z.object({
  demo: z.literal(false).optional(),
  handle: z
    .string()
    .transform(normalizeHandle)
    .pipe(z.string().min(1, "Handle is required.").max(32)),
  password: z
    .string()
    .min(1, "Password is required.")
    .max(128, "Password is too long."),
});

export const LoginBodySchema = z.union([
  DemoLoginBodySchema,
  CredentialLoginBodySchema,
]);

export const CreatePostBodySchema = z.object({
  jobId: z.string().trim().min(1).max(64).optional(),
  videoUrl: SafeMediaUrlSchema.optional(),
  rawVideoUrl: SafeMediaUrlSchema.optional(),
  studioPreviewUrl: SafeMediaUrlSchema.optional(),
  albumCoverUrl: SafeMediaUrlSchema.optional(),
  caption: safeTextField({
    max: 320,
    maxMessage: "Caption must be at most 320 characters.",
  })
    .optional()
    .default(""),
  tags: z
    .array(
      safeTextField({
        max: 40,
        maxMessage: "Each tag must be at most 40 characters.",
      })
    )
    .max(12, "At most 12 tags are allowed.")
    .optional(),
  audioModeBadge: AudioModeBadgeSchema.optional(),
  artist: safeTextField({
    min: 1,
    max: 80,
    minMessage: "Artist cannot be empty.",
    maxMessage: "Artist must be at most 80 characters.",
  }).optional(),
  trackTitle: safeTextField({
    min: 1,
    max: 120,
    minMessage: "Track title cannot be empty.",
    maxMessage: "Track title must be at most 120 characters.",
  }).optional(),
  stageLabel: safeTextField({
    min: 1,
    max: 80,
    minMessage: "Stage label cannot be empty.",
    maxMessage: "Stage label must be at most 80 characters.",
  }).optional(),
  stageQr: z.string().trim().min(1).max(60).optional(),
  viralScore: z.number().finite().min(0).max(100).optional(),
  durationSec: z.number().finite().min(0).max(3600).optional(),
  guestHandle: z.string().trim().max(32).optional(),
  guestDisplayName: safeTextField({
    max: 48,
    maxMessage: "Guest display name must be at most 48 characters.",
  }).optional(),
});

export const CreateCommentBodySchema = z.object({
  text: safeTextField({
    min: 1,
    max: 280,
    minMessage: "Comment cannot be empty.",
    maxMessage: "Comment must be at most 280 characters.",
  }),
  parentCommentId: z
    .string()
    .trim()
    .max(64, "Invalid parentCommentId.")
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  replyToHandle: z
    .string()
    .trim()
    .max(32, "Invalid replyToHandle.")
    .nullish()
    .transform((v) => {
      if (!v) return undefined;
      const clean = normalizeHandle(v);
      return clean || undefined;
    }),
});
