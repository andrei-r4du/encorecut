"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Heart,
  Loader2,
  LogOut,
  Maximize2,
  MessageCircle,
  Minimize2,
  Music,
  Play,
  Plus,
  Share2,
  UserCheck,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { ClipJob } from "@/lib/schema";
import { getPlanetSpriteUrl } from "@/lib/universe-assets";
import type {
  EnrichedSocialPost,
  FeedTab,
  PublicSocialUser,
  UserBadge,
} from "@/lib/social/schema";
import {
  AuthSheetModal,
  type AuthSessionResponse,
} from "@/components/feed/AuthSheetModal";
import { CommentsDrawer } from "@/components/feed/CommentsDrawer";
import { PostReelComposerModal } from "@/components/feed/PostReelComposerModal";
import { sanitizeHexColor, sanitizeMediaUrl } from "@/components/security/sanitize";

export interface SocialFeedViewProps {
  initialTab?: FeedTab;
  initialFocusPostId?: string | null;
  openComposerOnMount?: boolean;
  jobs: ClipJob[];
  onBackToSolarSystem: () => void;
  onGoToCapture: () => void;
  onFeedCountChange?: (count: number) => void;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(iso)) / 1000)
  );
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

interface FeedPostSlideProps {
  post: EnrichedSocialPost;
  isActive: boolean;
  /**
   * Active slide or a direct neighbour. Only these mount a real <video>: phones
   * (iOS especially) cap how many media players can be live at once, and every
   * mounted element holds a network connection + decoder memory.
   */
  nearActive: boolean;
  isMuted: boolean;
  currentUserId: string | null;
  onToggleMute: () => void;
  onEnsureUnmuted: () => void;
  onAudioSideChange: (
    side: "master" | "raw",
    autoUnmuted: boolean
  ) => void;
  onLike: (post: EnrichedSocialPost) => void;
  onEnsureLike: (post: EnrichedSocialPost) => void;
  onBookmark: (post: EnrichedSocialPost) => void;
  onFollow: (post: EnrichedSocialPost) => void;
  onOpenComments: (post: EnrichedSocialPost) => void;
  onShare: (post: EnrichedSocialPost) => void;
  onEnterFullscreen: (
    post: EnrichedSocialPost,
    audioSide: "master" | "raw"
  ) => void;
}

const FeedPostSlide = memo(function FeedPostSlide({
  post,
  isActive,
  nearActive,
  isMuted,
  currentUserId,
  onToggleMute,
  onEnsureUnmuted,
  onAudioSideChange,
  onLike,
  onEnsureLike,
  onBookmark,
  onFollow,
  onOpenComments,
  onShare,
  onEnterFullscreen,
}: FeedPostSlideProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [userPaused, setUserPaused] = useState(false);
  const [audioSide, setAudioSide] = useState<"master" | "raw">("master");
  const [audioPulse, setAudioPulse] = useState(false);
  const [heartBurst, setHeartBurst] = useState<{
    id: number;
    x: number;
    y: number;
  } | null>(null);
  const pendingAudioSyncRef = useRef<{
    time: number;
    shouldPlay: boolean;
    unmute: boolean;
  } | null>(null);
  const audioPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<{ time: number; timer: ReturnType<typeof setTimeout> | null }>({
    time: 0,
    timer: null,
  });

  const activeSrc =
    sanitizeMediaUrl(
      audioSide === "raw" && post.rawVideoUrl ? post.rawVideoUrl : post.videoUrl
    ) ?? undefined;

  // Reset pause state & auto-play / pause cleanly on slide visibility change
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;

    if (isActive) {
      if (!userPaused) {
        vid.muted = isMuted;
        vid.play().catch(() => {});
      }
    } else {
      vid.pause();
      setUserPaused(false);
    }
    // isMuted is applied here only for a freshly mounted element; the effect below owns mute changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, userPaused, nearActive]);

  // Keep muted state synced cleanly
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = isMuted;
  }, [isMuted, nearActive]);

  // Sync playback timestamp, mute state, and playback cleanly after A/B audio src switch
  useEffect(() => {
    const pending = pendingAudioSyncRef.current;
    const vid = videoRef.current;
    if (!pending || !vid) return;
    pendingAudioSyncRef.current = null;

    let cancelled = false;
    const applySync = () => {
      if (cancelled) return;
      try {
        const dur = Number.isFinite(vid.duration) ? vid.duration : 0;
        vid.currentTime =
          dur > 0.5 ? Math.min(pending.time, dur - 0.1) : pending.time;
      } catch {
        // Ignore seek errors before metadata is fully ready
      }
      vid.muted = pending.unmute ? false : isMuted;
      if (pending.shouldPlay) {
        vid.play().catch(() => {});
      }
    };

    if (vid.readyState >= 1) {
      applySync();
    } else {
      vid.addEventListener("loadedmetadata", applySync, { once: true });
    }

    return () => {
      cancelled = true;
      vid.removeEventListener("loadedmetadata", applySync);
    };
  }, [activeSrc, isMuted]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (lastTapRef.current.timer) clearTimeout(lastTapRef.current.timer);
      if (audioPulseTimerRef.current) clearTimeout(audioPulseTimerRef.current);
    };
  }, []);

  const handleToggleAudioSide = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!post.rawVideoUrl) return;
    const vid = videoRef.current;
    const savedTime = vid ? vid.currentTime : 0;
    const nextSide = audioSide === "master" ? "raw" : "master";
    const wasMuted = isMuted;

    pendingAudioSyncRef.current = {
      time: savedTime,
      shouldPlay: true,
      unmute: true,
    };

    // Auto-unmute and resume playback so the user immediately hears the A/B audio swap
    if (wasMuted) {
      onEnsureUnmuted();
    }
    setUserPaused(false);
    setAudioSide(nextSide);
    onAudioSideChange(nextSide, wasMuted);

    setAudioPulse(true);
    if (audioPulseTimerRef.current) clearTimeout(audioPulseTimerRef.current);
    audioPulseTimerRef.current = setTimeout(() => {
      setAudioPulse(false);
    }, 900);
  };

  const handleVideoTap = (e: React.MouseEvent<HTMLDivElement>) => {
    const now = Date.now();
    const rect = e.currentTarget.getBoundingClientRect();
    const tapX = e.clientX - rect.left;
    const tapY = e.clientY - rect.top;

    if (now - lastTapRef.current.time < 280) {
      // Double-tap -> Like heart burst!
      if (lastTapRef.current.timer) {
        clearTimeout(lastTapRef.current.timer);
        lastTapRef.current.timer = null;
      }
      lastTapRef.current.time = 0;
      const burstId = now;
      setHeartBurst({ id: burstId, x: tapX, y: tapY });
      setTimeout(() => {
        setHeartBurst((prev) => (prev?.id === burstId ? null : prev));
      }, 820);
      onEnsureLike(post);
      return;
    }

    lastTapRef.current.time = now;
    lastTapRef.current.timer = setTimeout(() => {
      lastTapRef.current.timer = null;
      const vid = videoRef.current;
      if (!vid) return;
      if (vid.paused) {
        setUserPaused(false);
        vid.play().catch(() => {});
      } else {
        setUserPaused(true);
        vid.pause();
      }
    }, 240);
  };

  const canFollow =
    !post.author.isGuest &&
    post.author.id !== "guest" &&
    post.author.id !== currentUserId;

  const tickerText = `♪ ${post.artist} — ${post.trackTitle} • ${
    audioSide === "raw" ? "RAW MIC" : post.audioModeBadge
  } • ${post.stageLabel}`;

  return (
    <article
      data-post-id={post.id}
      className="relative flex h-[100dvh] w-full shrink-0 snap-start snap-always items-center justify-center bg-[#07070A] sm:px-4 sm:pt-16 sm:pb-5"
    >
      {/* 9:16 Cinema Frame: edge-to-edge 100dvh on mobile, sleek centered 9:16 card on desktop */}
      <div className="relative h-full w-full overflow-hidden bg-black sm:h-[min(calc(100dvh-96px),780px)] sm:w-auto sm:max-w-[430px] sm:aspect-[9/16] sm:rounded-[24px] sm:border sm:border-white/14 sm:shadow-[0_28px_80px_-24px_rgba(0,0,0,0.95)]">
        {/* Tap surface & Video (strictly object-contain on #000000) */}
        <div
          onClick={handleVideoTap}
          className="relative h-full w-full cursor-pointer bg-black select-none"
        >
          {nearActive ? (
            <video
              ref={videoRef}
              src={activeSrc}
              loop
              playsInline
              muted={isMuted}
              preload={isActive ? "auto" : "metadata"}
              className="h-full w-full bg-black object-contain"
            />
          ) : (
            <div className="h-full w-full bg-black" aria-hidden="true" />
          )}

          {/* Subtle top & bottom readability vignettes */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/70 via-black/25 to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-black/88 via-black/45 to-transparent" />

          {/* Active Audio Mode & Mute Pill (top-right inside frame, below global header on mobile) */}
          <div className="absolute top-[60px] right-3 z-10 flex items-center gap-1.5 sm:top-3.5">
            <span
              className={`rounded-full border px-2.5 py-1 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase backdrop-blur-md transition-all duration-300 ${
                audioSide === "raw"
                  ? "border-[#FF4D1C]/70 bg-[#FF4D1C]/22 text-[#FFB39E]"
                  : "border-[#D9FF00]/60 bg-black/55 text-[#D9FF00]"
              } ${
                audioPulse
                  ? audioSide === "raw"
                    ? "scale-105 ring-2 ring-[#FF4D1C]/60"
                    : "scale-105 ring-2 ring-[#D9FF00]/60"
                  : ""
              }`}
            >
              {audioSide === "raw" ? "RAW MIC" : post.audioModeBadge}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleMute();
              }}
              aria-label={isMuted ? "Unmute feed audio" : "Mute feed audio"}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/18 bg-black/55 text-[#F7F7F2] backdrop-blur-md transition-colors hover:border-[#00E5FF] hover:text-[#00E5FF] cursor-pointer"
            >
              {isMuted ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4 text-[#D9FF00]" />
              )}
            </button>
          </div>

          {/* Centered Play Indicator when paused */}
          {userPaused && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full border border-white/25 bg-black/60 text-[#D9FF00] backdrop-blur-md">
                <Play className="ml-1 h-7 w-7 fill-current" />
              </div>
            </div>
          )}

          {/* Double-Tap Heart Burst */}
          {heartBurst && (
            <div
              key={heartBurst.id}
              className="pulse-heart-burst pointer-events-none absolute z-20"
              style={{ left: heartBurst.x, top: heartBurst.y }}
            >
              <Heart className="h-20 w-20 fill-[#FF4D1C] text-[#D9FF00] drop-shadow-[0_0_24px_rgba(255,77,28,0.8)]" />
            </div>
          )}
        </div>

        {/* Right-Side Vertical Action Rail */}
        <div className="absolute right-2.5 bottom-20 z-20 flex flex-col items-center gap-3.5 sm:right-3 sm:bottom-16">
          {/* Creator Avatar + Quick Follow Badge */}
          <div className="relative mb-1">
            <div
              className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-[#07070A] font-mono-tech text-xs font-bold text-[#07070A] shadow-lg"
              style={{ backgroundColor: sanitizeHexColor(post.author.avatarColor, "#00E5FF") }}
              title={`@${post.author.handle}`}
            >
              {post.author.avatarInitials}
            </div>
            {canFollow && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onFollow(post);
                }}
                aria-label={
                  post.viewerIsFollowing
                    ? `Unfollow @${post.author.handle}`
                    : `Follow @${post.author.handle}`
                }
                className={`absolute -bottom-2 left-1/2 flex h-5 w-5 -translate-x-1/2 items-center justify-center rounded-full border border-[#07070A] transition-transform hover:scale-110 cursor-pointer ${
                  post.viewerIsFollowing
                    ? "bg-[#00E5FF] text-[#07070A]"
                    : "bg-[#D9FF00] text-[#07070A]"
                }`}
              >
                {post.viewerIsFollowing ? (
                  <Check className="h-3 w-3 stroke-[3]" />
                ) : (
                  <Plus className="h-3 w-3 stroke-[3]" />
                )}
              </button>
            )}
          </div>

          {/* Like */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onLike(post);
            }}
            aria-label={post.viewerHasLiked ? "Unlike post" : "Like post"}
            className="group flex flex-col items-center gap-1 cursor-pointer"
          >
            <span
              className={`flex h-11 w-11 items-center justify-center rounded-full border backdrop-blur-md transition-all group-active:scale-90 ${
                post.viewerHasLiked
                  ? "border-[#FF4D1C]/70 bg-[#FF4D1C]/22 text-[#FF4D1C] shadow-[0_0_18px_rgba(255,77,28,0.4)]"
                  : "border-white/15 bg-black/45 text-[#F7F7F2] hover:border-[#D9FF00]/60"
              }`}
            >
              <Heart
                className={`h-5 w-5 transition-transform ${
                  post.viewerHasLiked ? "scale-110 fill-[#FF4D1C]" : ""
                }`}
              />
            </span>
            <span
              className={`font-mono-tech text-[10px] font-bold ${
                post.viewerHasLiked ? "text-[#D9FF00]" : "text-[#F7F7F2]"
              }`}
            >
              {formatCompactCount(post.likeCount)}
            </span>
          </button>

          {/* Comments */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenComments(post);
            }}
            aria-label={`Open comments (${post.commentCount})`}
            className="group flex flex-col items-center gap-1 cursor-pointer"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-[#F7F7F2] backdrop-blur-md transition-all hover:border-[#00E5FF]/60 group-active:scale-90">
              <MessageCircle className="h-5 w-5" />
            </span>
            <span className="font-mono-tech text-[10px] font-bold text-[#F7F7F2]">
              {formatCompactCount(post.commentCount)}
            </span>
          </button>

          {/* A/B Audio Toggle (RAW vs MASTER) */}
          <button
            type="button"
            disabled={!post.rawVideoUrl}
            onClick={handleToggleAudioSide}
            aria-pressed={audioSide === "raw"}
            aria-label={
              audioSide === "master"
                ? "Switch to raw concert mic audio"
                : "Switch to studio master audio"
            }
            className="group flex flex-col items-center gap-1 disabled:opacity-45 cursor-pointer"
          >
            <span
              className={`flex h-11 w-11 flex-col items-center justify-center rounded-full border font-mono-tech text-[9px] font-bold tracking-wider backdrop-blur-md transition-all group-active:scale-90 ${
                audioSide === "raw"
                  ? "border-[#FF4D1C] bg-[#FF4D1C]/25 text-[#FF4D1C] shadow-[0_0_16px_rgba(255,77,28,0.35)]"
                  : "border-[#D9FF00]/70 bg-[#D9FF00]/16 text-[#D9FF00] shadow-[0_0_16px_rgba(217,255,0,0.28)]"
              } ${audioPulse ? "scale-110" : ""}`}
            >
              <span>A/B</span>
            </span>
            <span
              className={`font-mono-tech text-[9px] font-bold uppercase ${
                audioSide === "raw" ? "text-[#FF4D1C]" : "text-[#D9FF00]"
              }`}
            >
              {audioSide === "raw" ? "RAW" : "MASTER"}
            </span>
          </button>

          {/* Bookmark */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onBookmark(post);
            }}
            aria-label={
              post.viewerHasBookmarked ? "Remove bookmark" : "Bookmark post"
            }
            className="group flex flex-col items-center gap-1 cursor-pointer"
          >
            <span
              className={`flex h-11 w-11 items-center justify-center rounded-full border backdrop-blur-md transition-all group-active:scale-90 ${
                post.viewerHasBookmarked
                  ? "border-[#00E5FF]/75 bg-[#00E5FF]/20 text-[#00E5FF]"
                  : "border-white/15 bg-black/45 text-[#F7F7F2] hover:border-[#00E5FF]/60"
              }`}
            >
              <Bookmark
                className={`h-5 w-5 ${
                  post.viewerHasBookmarked ? "fill-[#00E5FF]" : ""
                }`}
              />
            </span>
            <span
              className={`font-mono-tech text-[10px] font-bold ${
                post.viewerHasBookmarked ? "text-[#00E5FF]" : "text-[#F7F7F2]"
              }`}
            >
              {formatCompactCount(post.bookmarkCount)}
            </span>
          </button>

          {/* Share */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShare(post);
            }}
            aria-label="Share post link"
            className="group flex flex-col items-center gap-1 cursor-pointer"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-[#F7F7F2] backdrop-blur-md transition-all hover:border-[#D9FF00]/60 group-active:scale-90">
              <Share2 className="h-5 w-5" />
            </span>
            <span className="font-mono-tech text-[10px] font-bold text-[#F7F7F2]">
              {formatCompactCount(post.shareCount)}
            </span>
          </button>

          {/* Fullscreen (object-contain black-bar fit) */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onEnterFullscreen(post, audioSide);
            }}
            aria-label="Enter fullscreen playback"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/45 text-[#9CA3AF] backdrop-blur-md transition-colors hover:border-white/40 hover:text-white cursor-pointer"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>

        {/* Bottom Post Metadata Overlay (Within Safe Margins) */}
        <div className="pointer-events-none absolute right-[72px] bottom-5 left-4 z-20 space-y-2 sm:bottom-5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono-tech text-xs font-bold text-[#F7F7F2] drop-shadow">
              @{post.author.handle}
            </span>
            {post.author.badge !== "fan" && (
              <span className="rounded-full border border-[#00E5FF]/45 bg-[#00E5FF]/15 px-2 py-0.5 font-mono-tech text-[8px] font-bold tracking-[0.14em] uppercase text-[#00E5FF]">
                {post.author.badge}
              </span>
            )}
            <span className="font-mono-tech text-[10px] text-[#9CA3AF]">
              · {formatRelativeTime(post.createdAt)}
            </span>
          </div>

          {post.caption && (
            <p className="line-clamp-3 text-xs leading-relaxed text-[#F7F7F2]/95 drop-shadow">
              {post.caption}
            </p>
          )}

          {post.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 font-mono-tech text-[10px] text-[#00E5FF]">
              {post.tags.slice(0, 4).map((tag) => (
                <span key={tag}>#{tag}</span>
              ))}
            </div>
          )}

          {/* Scrolling Audio Ticker Pill */}
          <div className="inline-flex max-w-full items-center gap-2 overflow-hidden rounded-full border border-white/18 bg-black/60 px-3 py-1.5 backdrop-blur-md">
            <Music className="h-3 w-3 shrink-0 text-[#D9FF00]" />
            <div className="min-w-0 flex-1 overflow-hidden">
              <div className="pulse-ticker-track font-mono-tech text-[10px] font-semibold tracking-[0.06em] text-[#F7F7F2]">
                <span className="pr-8">{tickerText}</span>
                <span className="pr-8" aria-hidden="true">
                  {tickerText}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
});

export function SocialFeedView({
  initialTab = "foryou",
  initialFocusPostId = null,
  openComposerOnMount = false,
  jobs,
  onBackToSolarSystem,
  onGoToCapture,
  onFeedCountChange,
}: SocialFeedViewProps) {
  const [tab, setTab] = useState<FeedTab>(initialTab);
  const [posts, setPosts] = useState<EnrichedSocialPost[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(true);

  // Auth state
  const [currentUser, setCurrentUser] = useState<PublicSocialUser | null>(null);
  const [demoAccount, setDemoAccount] = useState<{
    handle: string;
    displayName: string;
    badge: UserBadge;
  } | null>(null);
  const [authSheet, setAuthSheet] = useState<{
    open: boolean;
    reason?: string | null;
  }>({ open: false, reason: null });
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  // Drawers & Modals
  const [commentsPost, setCommentsPost] = useState<EnrichedSocialPost | null>(
    null
  );
  const [composerOpen, setComposerOpen] = useState(openComposerOnMount);
  const [fullscreenState, setFullscreenState] = useState<{
    post: EnrichedSocialPost;
    audioSide: "master" | "raw";
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const consumedFocusPostIdRef = useRef<string | null>(null);
  const feedReqSeqRef = useRef(0);
  const feedAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingScrollTopRef = useRef(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      feedAbortRef.current?.abort();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Load current session from /api/auth/me
  const refreshSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as AuthSessionResponse;
      setCurrentUser(data.user ?? null);
      if (data.demoAccount !== undefined) {
        setDemoAccount(data.demoAccount ?? null);
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  // Fetch social feed page with AbortController + request sequence guard against rapid tab-switch races
  const loadFeed = useCallback(
    async (
      targetTab: FeedTab,
      cursor?: string | null,
      append = false,
      focusPostId?: string | null
    ) => {
      let reqSeq: number;
      let controller: AbortController;

      if (append) {
        reqSeq = feedReqSeqRef.current;
        controller = new AbortController();
        setLoadingMore(true);
      } else {
        feedAbortRef.current?.abort();
        controller = new AbortController();
        feedAbortRef.current = controller;
        reqSeq = ++feedReqSeqRef.current;
        setLoading(true);
        setLoadingMore(false);
      }

      try {
        const params = new URLSearchParams({ tab: targetTab, limit: "8" });
        if (cursor) params.set("cursor", cursor);
        if (focusPostId && !append) params.set("post", focusPostId);

        const res = await fetch(`/api/social/feed?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          posts: EnrichedSocialPost[];
          nextCursor: string | null;
          hasMore: boolean;
          totalCount: number;
        };

        // Ignore stale responses if the user switched tabs while this request was in flight
        if (reqSeq !== feedReqSeqRef.current) return;
        if (focusPostId && !append) {
          consumedFocusPostIdRef.current = focusPostId;
        }

        setPosts((prev) => {
          if (!append) return data.posts;
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...data.posts.filter((p) => !seen.has(p.id))];
        });
        setNextCursor(data.nextCursor);
        setHasMore(data.hasMore);
        if (!append) {
          pendingScrollTopRef.current = true;
          setActiveIndex(0);
        }
        if (targetTab === "foryou" && onFeedCountChange) {
          onFeedCountChange(data.totalCount);
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
      } finally {
        if (reqSeq === feedReqSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [onFeedCountChange]
  );

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    const focus =
      initialFocusPostId && consumedFocusPostIdRef.current !== initialFocusPostId
        ? initialFocusPostId
        : null;
    void loadFeed(tab, null, false, focus);
  }, [tab, initialFocusPostId, loadFeed]);

  // Reset scroll position to the top slide strictly after React commits a new/prepended post list
  useEffect(() => {
    if (!pendingScrollTopRef.current) return;
    pendingScrollTopRef.current = false;
    const snapTop = () => {
      scrollerRef.current?.scrollTo({ top: 0, behavior: "instant" });
      setActiveIndex(0);
    };
    snapTop();
    const rafId = requestAnimationFrame(snapTop);
    return () => cancelAnimationFrame(rafId);
  }, [posts]);

  // IntersectionObserver (threshold: 0.7) to track active centered post & trigger infinite load
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || posts.length === 0) return;

    const slides = Array.from(
      scroller.querySelectorAll<HTMLElement>("[data-post-id]")
    );
    if (slides.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.7) {
            const id = entry.target.getAttribute("data-post-id");
            const idx = posts.findIndex((p) => p.id === id);
            if (idx !== -1) {
              setActiveIndex(idx);
              if (idx >= posts.length - 2 && hasMore && nextCursor && !loadingMore) {
                void loadFeed(tab, nextCursor, true);
              }
            }
          }
        }
      },
      { root: scroller, threshold: [0.7] }
    );

    for (const slide of slides) observer.observe(slide);
    return () => observer.disconnect();
  }, [posts, hasMore, nextCursor, loadingMore, loadFeed, tab]);

  const scrollToIndex = useCallback((nextIdx: number) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const clamped = Math.max(0, Math.min(posts.length - 1, nextIdx));
    const slide = scroller.querySelectorAll<HTMLElement>("[data-post-id]")[clamped];
    if (slide) {
      slide.scrollIntoView({ behavior: "smooth", block: "start" });
      setActiveIndex(clamped);
    }
  }, [posts.length]);

  // Keyboard shortcuts: ArrowUp/ArrowDown snap navigation + Escape layered close
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        if (fullscreenState) {
          setFullscreenState(null);
          return;
        }
        if (authSheet.open) {
          setAuthSheet({ open: false, reason: null });
          return;
        }
        if (commentsPost) {
          setCommentsPost(null);
          return;
        }
        if (composerOpen) {
          setComposerOpen(false);
          return;
        }
        if (accountMenuOpen) {
          setAccountMenuOpen(false);
          return;
        }
        onBackToSolarSystem();
        return;
      }

      if (inInput || authSheet.open || commentsPost || composerOpen || fullscreenState) {
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        scrollToIndex(activeIndex + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        scrollToIndex(activeIndex - 1);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    accountMenuOpen,
    activeIndex,
    authSheet.open,
    commentsPost,
    composerOpen,
    fullscreenState,
    onBackToSolarSystem,
    scrollToIndex,
  ]);

  const handleAuthSuccess = (data: AuthSessionResponse) => {
    setCurrentUser(data.user ?? null);
    showToast(`Signed in as @${data.user?.handle}`);
    void loadFeed(tab, null, false);
  };

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setCurrentUser(null);
    setAccountMenuOpen(false);
    showToast("Signed out");
    void loadFeed(tab, null, false);
  };

  const handleLike = async (post: EnrichedSocialPost) => {
    if (!currentUser) {
      setAuthSheet({ open: true, reason: "Sign in to like concert reels." });
      return;
    }

    const prevLiked = post.viewerHasLiked;
    const prevCount = post.likeCount;
    // Optimistic update
    setPosts((prev) =>
      prev.map((p) =>
        p.id === post.id
          ? {
              ...p,
              viewerHasLiked: !prevLiked,
              likeCount: Math.max(0, prevCount + (prevLiked ? -1 : 1)),
            }
          : p
      )
    );

    try {
      const res = await fetch(
        `/api/social/posts/${encodeURIComponent(post.id)}/like`,
        { method: "POST" }
      );
      if (res.status === 401) {
        setAuthSheet({ open: true, reason: "Sign in to like concert reels." });
        throw new Error("Unauthorized");
      }
      if (!res.ok) throw new Error("Failed");
      const data = (await res.json()) as { liked: boolean; likeCount: number };
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? { ...p, viewerHasLiked: data.liked, likeCount: data.likeCount }
            : p
        )
      );
    } catch {
      // Rollback optimistic update
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? { ...p, viewerHasLiked: prevLiked, likeCount: prevCount }
            : p
        )
      );
    }
  };

  const handleEnsureLike = (post: EnrichedSocialPost) => {
    if (!currentUser) {
      setAuthSheet({ open: true, reason: "Sign in to like concert reels." });
      return;
    }
    if (!post.viewerHasLiked) {
      void handleLike(post);
    }
  };

  const handleBookmark = async (post: EnrichedSocialPost) => {
    if (!currentUser) {
      setAuthSheet({
        open: true,
        reason: "Sign in to save reels to your bookmarks.",
      });
      return;
    }

    const prevSaved = post.viewerHasBookmarked;
    const prevCount = post.bookmarkCount;
    setPosts((prev) =>
      prev.map((p) =>
        p.id === post.id
          ? {
              ...p,
              viewerHasBookmarked: !prevSaved,
              bookmarkCount: Math.max(0, prevCount + (prevSaved ? -1 : 1)),
            }
          : p
      )
    );

    try {
      const res = await fetch(
        `/api/social/posts/${encodeURIComponent(post.id)}/bookmark`,
        { method: "POST" }
      );
      if (res.status === 401) {
        setAuthSheet({
          open: true,
          reason: "Sign in to save reels to your bookmarks.",
        });
        throw new Error("Unauthorized");
      }
      if (!res.ok) throw new Error("Failed");
      const data = (await res.json()) as {
        bookmarked: boolean;
        bookmarkCount: number;
      };
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? {
                ...p,
                viewerHasBookmarked: data.bookmarked,
                bookmarkCount: data.bookmarkCount,
              }
            : p
        )
      );
      showToast(data.bookmarked ? "Saved to Bookmarks" : "Removed Bookmark");
    } catch {
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? {
                ...p,
                viewerHasBookmarked: prevSaved,
                bookmarkCount: prevCount,
              }
            : p
        )
      );
    }
  };

  const handleFollow = async (post: EnrichedSocialPost) => {
    if (!currentUser) {
      setAuthSheet({
        open: true,
        reason: `Sign in to follow @${post.author.handle}.`,
      });
      return;
    }
    const targetId = post.author.id;
    const prevFollowing = post.viewerIsFollowing;

    setPosts((prev) =>
      prev.map((p) =>
        p.author.id === targetId
          ? { ...p, viewerIsFollowing: !prevFollowing }
          : p
      )
    );

    try {
      const res = await fetch(
        `/api/social/users/${encodeURIComponent(targetId)}/follow`,
        { method: "POST" }
      );
      if (res.status === 401) {
        setAuthSheet({
          open: true,
          reason: `Sign in to follow @${post.author.handle}.`,
        });
        throw new Error("Unauthorized");
      }
      if (!res.ok) throw new Error("Failed");
      const data = (await res.json()) as { following: boolean };
      setPosts((prev) =>
        prev.map((p) =>
          p.author.id === targetId
            ? { ...p, viewerIsFollowing: data.following }
            : p
        )
      );
      showToast(
        data.following
          ? `Following @${post.author.handle}`
          : `Unfollowed @${post.author.handle}`
      );
    } catch {
      setPosts((prev) =>
        prev.map((p) =>
          p.author.id === targetId
            ? { ...p, viewerIsFollowing: prevFollowing }
            : p
        )
      );
    }
  };

  const handleShare = async (post: EnrichedSocialPost) => {
    const sharePath = `/?planet=feed&post=${encodeURIComponent(post.id)}`;
    const fullUrl =
      typeof window !== "undefined"
        ? `${window.location.origin}${sharePath}`
        : sharePath;

    setPosts((prev) =>
      prev.map((p) =>
        p.id === post.id ? { ...p, shareCount: p.shareCount + 1 } : p
      )
    );

    try {
      const res = await fetch(
        `/api/social/posts/${encodeURIComponent(post.id)}/share`,
        { method: "POST" }
      );
      if (res.ok) {
        const data = (await res.json()) as { shareCount: number };
        setPosts((prev) =>
          prev.map((p) =>
            p.id === post.id ? { ...p, shareCount: data.shareCount } : p
          )
        );
      }
    } catch {
      // Keep optimistic count
    }

    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullUrl);
      }
    } catch {
      // Clipboard may be blocked in non-HTTPS contexts
    }

    const isTouchMobile =
      typeof window !== "undefined" &&
      window.matchMedia("(pointer: coarse)").matches;
    if (
      isTouchMobile &&
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function"
    ) {
      try {
        await navigator.share({
          title: `${post.artist} — ${post.trackTitle} | EncoreCut`,
          text: post.caption || `${post.artist} — ${post.trackTitle}`,
          url: fullUrl,
        });
      } catch {
        // User dismissed native share sheet
      }
    }

    showToast("LINK COPIED");
  };

  const handlePostPublished = (newPost: EnrichedSocialPost) => {
    pendingScrollTopRef.current = true;
    setTab("foryou");
    setPosts((prev) => [newPost, ...prev.filter((p) => p.id !== newPost.id)]);
    setActiveIndex(0);
    requestAnimationFrame(() => {
      scrollerRef.current?.scrollTo({ top: 0, behavior: "instant" });
      setActiveIndex(0);
    });
    showToast("PUBLISHED TO PULSE FEED");
  };

  // Slides are memoized, so hand them callbacks that never change identity and
  // always reach the latest handlers (which close over current feed state).
  const slideHandlersRef = useRef({
    handleLike,
    handleEnsureLike,
    handleBookmark,
    handleFollow,
    handleShare,
    showToast,
  });
  useLayoutEffect(() => {
    slideHandlersRef.current = {
      handleLike,
      handleEnsureLike,
      handleBookmark,
      handleFollow,
      handleShare,
      showToast,
    };
  });
  const slideCallbacks = useMemo(
    () => ({
      onToggleMute: () => setIsMuted((m) => !m),
      onEnsureUnmuted: () => setIsMuted(false),
      onAudioSideChange: (side: "master" | "raw", autoUnmuted: boolean) => {
        const label =
          side === "raw"
            ? "A/B AUDIO · RAW CONCERT MIC"
            : "A/B AUDIO · STUDIO MASTER";
        slideHandlersRef.current.showToast(
          autoUnmuted ? `${label} (UNMUTED)` : label
        );
      },
      onLike: (p: EnrichedSocialPost) =>
        void slideHandlersRef.current.handleLike(p),
      onEnsureLike: (p: EnrichedSocialPost) =>
        slideHandlersRef.current.handleEnsureLike(p),
      onBookmark: (p: EnrichedSocialPost) =>
        void slideHandlersRef.current.handleBookmark(p),
      onFollow: (p: EnrichedSocialPost) =>
        void slideHandlersRef.current.handleFollow(p),
      onOpenComments: (p: EnrichedSocialPost) => setCommentsPost(p),
      onShare: (p: EnrichedSocialPost) =>
        void slideHandlersRef.current.handleShare(p),
      onEnterFullscreen: (p: EnrichedSocialPost, side: "master" | "raw") =>
        setFullscreenState({ post: p, audioSide: side }),
    }),
    []
  );

  const fullscreenPortal =
    fullscreenState && typeof document !== "undefined"
      ? createPortal(
          <div
            className="encorecut-video-stage encorecut-video-stage-fs fixed inset-0 z-[9999] flex items-center justify-center bg-black"
            role="dialog"
            aria-modal="true"
            aria-label="Fullscreen reel playback"
          >
            <div className="fixed top-4 right-4 left-4 z-[10000] flex items-center justify-between gap-2">
              <span className="truncate rounded-full border border-white/15 bg-black/70 px-3 py-1.5 font-mono-tech text-[10px] font-bold text-[#D9FF00] backdrop-blur-md">
                @{fullscreenState.post.author.handle} ·{" "}
                {fullscreenState.post.artist} — {fullscreenState.post.trackTitle}
              </span>
              <button
                type="button"
                onClick={() => setFullscreenState(null)}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border border-white/25 bg-black/75 px-3.5 py-2 font-mono-tech text-[11px] font-bold uppercase whitespace-nowrap text-[#F7F7F2] backdrop-blur-md hover:border-[#D9FF00] hover:text-[#D9FF00] cursor-pointer"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                <span>Exit Fullscreen</span>
              </button>
            </div>
            <div className="encorecut-video-frame relative bg-black">
              <video
                src={
                  sanitizeMediaUrl(
                    fullscreenState.audioSide === "raw" &&
                      fullscreenState.post.rawVideoUrl
                      ? fullscreenState.post.rawVideoUrl
                      : fullscreenState.post.videoUrl
                  ) ?? undefined
                }
                autoPlay
                loop
                controls
                playsInline
                className="h-full w-full bg-black object-contain"
              />
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <section
      className="fixed inset-0 z-30 flex flex-col overflow-hidden bg-[#07070A] text-[#F7F7F2]"
      aria-label="Pulse Feed"
    >
      {/* Top Minimal Floating Bar — compact <=390px single-line fit on mobile */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-40 flex max-w-full items-center justify-between gap-1 px-2 py-2.5 sm:gap-2 sm:px-6 sm:py-3.5">
        {/* Left: Persistent Back to Solar System with Pulse Feed 2D Planet Sprite */}
        <button
          type="button"
          onClick={onBackToSolarSystem}
          aria-label="Back to Solar System"
          className="pointer-events-auto inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-[#07070A]/80 px-2.5 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase whitespace-nowrap text-[#F7F7F2] backdrop-blur-md transition-colors hover:border-[#D9FF00] hover:text-[#D9FF00] cursor-pointer sm:h-auto sm:w-auto sm:px-4 sm:py-2"
        >
          <ArrowLeft className="h-4 w-4 shrink-0 text-[#D9FF00] sm:h-3.5 sm:w-3.5" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={getPlanetSpriteUrl("feed")}
            alt=""
            width={18}
            height={18}
            className="h-[18px] w-[18px] shrink-0 object-contain"
          />
          <span className="hidden sm:inline">BACK TO SOLAR SYSTEM</span>
        </button>

        {/* Center: FOR YOU | FOLLOWING | TRENDING 3-Tab Switcher */}
        <nav
          data-tour="pulse-feed"
          className="pointer-events-auto flex shrink-0 items-center gap-2 rounded-full border border-white/12 bg-[#07070A]/78 px-2.5 py-1.5 backdrop-blur-md sm:gap-5 sm:px-5"
          aria-label="Feed tabs"
        >
          <button
            type="button"
            aria-pressed={tab === "foryou"}
            onClick={() => setTab("foryou")}
            className={`relative py-1 font-mono-tech text-[9px] font-bold tracking-[0.06em] uppercase whitespace-nowrap transition-colors cursor-pointer sm:text-[11px] sm:tracking-[0.16em] ${
              tab === "foryou"
                ? "text-[#D9FF00]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            FOR YOU
            {tab === "foryou" && (
              <span className="absolute right-0 -bottom-0.5 left-0 h-[2px] bg-[#D9FF00]" />
            )}
          </button>
          <button
            type="button"
            aria-pressed={tab === "following"}
            onClick={() => setTab("following")}
            className={`relative py-1 font-mono-tech text-[9px] font-bold tracking-[0.06em] uppercase whitespace-nowrap transition-colors cursor-pointer sm:text-[11px] sm:tracking-[0.16em] ${
              tab === "following"
                ? "text-[#00E5FF]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            FOLLOWING
            {tab === "following" && (
              <span className="absolute right-0 -bottom-0.5 left-0 h-[2px] bg-[#00E5FF]" />
            )}
          </button>
          <button
            type="button"
            aria-pressed={tab === "trending"}
            onClick={() => setTab("trending")}
            className={`relative py-1 font-mono-tech text-[9px] font-bold tracking-[0.06em] uppercase whitespace-nowrap transition-colors cursor-pointer sm:text-[11px] sm:tracking-[0.16em] ${
              tab === "trending"
                ? "text-[#FF4D1C]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            TRENDING
            {tab === "trending" && (
              <span className="absolute right-0 -bottom-0.5 left-0 h-[2px] bg-[#FF4D1C]" />
            )}
          </button>
        </nav>

        {/* Right: + POST & Account Pill */}
        <div className="pointer-events-auto relative flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => setComposerOpen(true)}
            aria-label="Post a reel to Pulse Feed"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1 rounded-full bg-[#D9FF00] font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase whitespace-nowrap text-[#07070A] transition-transform hover:scale-105 cursor-pointer sm:h-auto sm:w-auto sm:px-3.5 sm:py-2"
          >
            <Plus className="h-4 w-4 stroke-[2.6] sm:h-3.5 sm:w-3.5" />
            <span className="hidden sm:inline">POST</span>
          </button>

          {currentUser ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setAccountMenuOpen((o) => !o)}
                aria-label={`Account @${currentUser.handle}`}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[#00E5FF]/55 bg-[#07070A]/80 font-mono-tech text-[10px] font-bold whitespace-nowrap text-[#F7F7F2] backdrop-blur-md transition-colors hover:border-[#00E5FF] cursor-pointer sm:h-auto sm:w-auto sm:max-w-[170px] sm:px-3 sm:py-2"
              >
                <span
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-[#07070A] sm:h-2 sm:w-2 sm:text-[0px]"
                  style={{ backgroundColor: sanitizeHexColor(currentUser.avatarColor, "#00E5FF") }}
                >
                  <span className="sm:hidden">{currentUser.avatarInitials}</span>
                </span>
                <span className="hidden truncate sm:inline">
                  @{currentUser.handle}
                </span>
              </button>

              {accountMenuOpen && (
                <div className="absolute top-12 right-0 z-50 w-52 rounded-2xl border border-white/15 bg-[#0A0C12]/96 p-3 shadow-2xl backdrop-blur-xl">
                  <div className="truncate text-xs font-bold text-[#F7F7F2]">
                    {currentUser.displayName}
                  </div>
                  <div className="font-mono-tech text-[10px] text-[#00E5FF]">
                    @{currentUser.handle} · {currentUser.badge}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="mt-3 flex w-full items-center gap-2 rounded-xl border border-white/12 px-3 py-2 font-mono-tech text-[10px] font-bold uppercase text-[#FF4D1C] hover:bg-[#FF4D1C]/12 cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAuthSheet({ open: true, reason: null })}
              className="inline-flex h-9 shrink-0 items-center rounded-full border border-white/18 bg-[#07070A]/80 px-2 font-mono-tech text-[9px] font-bold tracking-[0.08em] uppercase whitespace-nowrap text-[#F7F7F2] backdrop-blur-md transition-colors hover:border-[#00E5FF] hover:text-[#00E5FF] cursor-pointer sm:h-auto sm:px-3.5 sm:py-2 sm:text-[10px] sm:tracking-[0.12em]"
            >
              SIGN IN
            </button>
          )}
        </div>
      </header>

      {/* Desktop Prev / Next Reel Rail */}
      {posts.length > 1 && (
        <div className="pointer-events-none fixed top-1/2 right-6 z-30 hidden -translate-y-1/2 flex-col gap-2 sm:flex">
          <button
            type="button"
            disabled={activeIndex <= 0}
            onClick={() => scrollToIndex(activeIndex - 1)}
            aria-label="Previous reel"
            className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border border-white/14 bg-[#07070A]/75 text-[#F7F7F2] backdrop-blur-md transition-colors hover:border-[#D9FF00] hover:text-[#D9FF00] disabled:opacity-30 cursor-pointer"
          >
            <ChevronUp className="h-5 w-5" />
          </button>
          <div className="text-center font-mono-tech text-[10px] text-[#9CA3AF]">
            {activeIndex + 1}/{posts.length}
          </div>
          <button
            type="button"
            disabled={activeIndex >= posts.length - 1}
            onClick={() => scrollToIndex(activeIndex + 1)}
            aria-label="Next reel"
            className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border border-white/14 bg-[#07070A]/75 text-[#F7F7F2] backdrop-blur-md transition-colors hover:border-[#D9FF00] hover:text-[#D9FF00] disabled:opacity-30 cursor-pointer"
          >
            <ChevronDown className="h-5 w-5" />
          </button>
        </div>
      )}

      {/* Main 2D Vertical Snap-Scroll Container */}
      <div
        ref={scrollerRef}
        className="no-scrollbar h-[100dvh] w-full snap-y snap-mandatory overflow-y-scroll [overflow-anchor:none]"
      >
        {loading ? (
          <div className="flex h-[100dvh] w-full flex-col items-center justify-center gap-3">
            <Loader2 className="h-7 w-7 animate-spin text-[#00E5FF]" />
            <span className="font-mono-tech text-xs tracking-[0.2em] uppercase text-[#9CA3AF]">
              Loading Pulse Feed...
            </span>
          </div>
        ) : posts.length === 0 ? (
          <div className="flex h-[100dvh] w-full flex-col items-center justify-center gap-4 px-6 text-center">
            <UserCheck className="h-9 w-9 text-[#00E5FF]" />
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-[#F7F7F2]">
                {tab === "following" && !currentUser
                  ? "Sign in to see creators you follow"
                  : tab === "following"
                    ? "Your Following feed is quiet"
                    : "No reels published yet"}
              </h2>
              <p className="max-w-sm text-xs text-[#9CA3AF]">
                {tab === "following" && !currentUser
                  ? "Use 1-Click Demo Login or create a creator handle to follow stage videographers and build your feed."
                  : "Explore For You to follow creators or publish your own mastered concert reel."}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {tab === "following" && !currentUser ? (
                <button
                  type="button"
                  onClick={() =>
                    setAuthSheet({
                      open: true,
                      reason: "Sign in to view your Following feed.",
                    })
                  }
                  className="liquid-cta px-5 py-2.5 text-xs font-bold uppercase cursor-pointer"
                >
                  Sign In / Quick Demo
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setTab("foryou")}
                  className="liquid-cta px-5 py-2.5 text-xs font-bold uppercase cursor-pointer"
                >
                  Explore For You
                </button>
              )}
              <button
                type="button"
                onClick={() => setComposerOpen(true)}
                className="rounded-full border border-white/18 px-4 py-2.5 font-mono-tech text-[11px] font-bold uppercase text-[#F7F7F2] hover:border-[#00E5FF] cursor-pointer"
              >
                + Post Reel
              </button>
            </div>
          </div>
        ) : (
          posts.map((post, idx) => (
            <FeedPostSlide
              key={post.id}
              post={post}
              // The fullscreen player has its own <video>: pause the slide underneath
              // so the phone isn't decoding (and possibly playing audio) twice.
              isActive={idx === activeIndex && !fullscreenState}
              nearActive={Math.abs(idx - activeIndex) <= 1}
              isMuted={isMuted}
              currentUserId={currentUser?.id ?? null}
              {...slideCallbacks}
            />
          ))
        )}
      </div>

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[#D9FF00]/55 bg-[#07070A]/92 px-4 py-2 font-mono-tech text-[11px] font-bold tracking-[0.16em] uppercase text-[#D9FF00] shadow-xl backdrop-blur-md"
        >
          {toast}
        </div>
      )}

      {/* Auth Sheet Modal */}
      <AuthSheetModal
        open={authSheet.open}
        reason={authSheet.reason}
        demoAccount={demoAccount}
        onClose={() => setAuthSheet({ open: false, reason: null })}
        onAuthSuccess={handleAuthSuccess}
      />

      {/* Comments Drawer */}
      <CommentsDrawer
        postId={commentsPost?.id ?? null}
        postTitle={
          commentsPost
            ? `${commentsPost.artist} — ${commentsPost.trackTitle}`
            : undefined
        }
        currentUser={currentUser}
        onClose={() => setCommentsPost(null)}
        onRequireAuth={(reason) => setAuthSheet({ open: true, reason })}
        onCommentCountChange={(postId, nextCount) => {
          setPosts((prev) =>
            prev.map((p) =>
              p.id === postId ? { ...p, commentCount: nextCount } : p
            )
          );
        }}
      />

      {/* Quick-Publish Composer Modal */}
      <PostReelComposerModal
        open={composerOpen}
        jobs={jobs}
        currentUser={currentUser}
        onClose={() => setComposerOpen(false)}
        onPublished={handlePostPublished}
        onGoToCapture={onGoToCapture}
      />

      {/* Black-Bar Object-Contain Fullscreen Portal */}
      {fullscreenPortal}
    </section>
  );
}
