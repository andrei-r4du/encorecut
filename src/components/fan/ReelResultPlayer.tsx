"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Heart,
  Lock,
  Maximize2,
  MessageCircle,
  Minimize2,
  Music,
  Pause,
  Play,
  RotateCcw,
  Send,
  Share2,
  ShieldCheck,
  Ticket,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { ClipJob } from "@/lib/schema";
import { releaseAudioRig } from "@/lib/audio-rig";
import { sanitizeExternalUrl, sanitizeMediaUrl } from "@/components/security/sanitize";

interface ReelResultPlayerProps {
  job: ClipJob;
  onReset: () => void;
  onAudioSourceChange?: (el: HTMLMediaElement | null, playing: boolean) => void;
  focusMode?: "full" | "watch-ab" | "safezone-share";
  onOpenShare?: () => void;
}

function formatMasteringChain(raw?: string): string {
  if (!raw || /highpass|acompressor|loudnorm|alimiter|equalizer/i.test(raw)) {
    return "Rumble Cut · Dynamics Compressor · Broadcast Loudness";
  }
  return raw;
}

function computeRawTarget(
  raw: HTMLVideoElement,
  peakStart: number,
  mainTime: number
): number {
  if (!Number.isFinite(raw.duration) || raw.duration <= 0.2) {
    return Math.max(0, peakStart + mainTime);
  }
  // Mirror the server-side startSec rule (render-reel.ts): short raws are cut
  // from 0, longer ones start at peakStart clamped so ~2s of tail remain.
  // Seeking (5 + t) on a 9s clip cut from 0 played the raw mic ~5s ahead of the
  // picture and jumped again on loop wrap.
  const start =
    raw.duration <= 10.5
      ? 0
      : Math.max(0, Math.min(peakStart, raw.duration - 2));
  return Math.max(0, start + mainTime) % raw.duration;
}

export function ReelResultPlayer({
  job,
  onReset,
  onAudioSourceChange,
  focusMode = "full",
  onOpenShare,
}: ReelResultPlayerProps) {
  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const rawAudioVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoStageRef = useRef<HTMLDivElement | null>(null);
  const resumeStateRef = useRef<{ time: number; playing: boolean } | null>(
    null
  );
  const isFullscreenRef = useRef(false);

  const [audioMode, setAudioMode] = useState<"studio" | "raw">("studio");
  const [safeZoneHud, setSafeZoneHud] = useState(
    focusMode === "safezone-share"
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(job.meta?.duration_sec ?? 12);
  const [captionCopied, setCaptionCopied] = useState(false);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [justUnlocked, setJustUnlocked] = useState(false);

  const peakStart = job.video_analysis.peak_start_sec ?? 0;
  const needsReview =
    job.status === "needs_review" ||
    job.outputs.artist_approval === "pending_review";
  const prevNeedsReviewRef = useRef(needsReview);

  useEffect(() => {
    if (prevNeedsReviewRef.current && !needsReview) {
      setJustUnlocked(true);
      const t = setTimeout(() => setJustUnlocked(false), 6000);
      prevNeedsReviewRef.current = needsReview;
      return () => clearTimeout(t);
    }
    if (needsReview) {
      // Re-locked while the "unlocked" banner was still up: the previous effect
      // pass ran its cleanup (killing the reset timer), so nothing would ever
      // clear justUnlocked and the contradictory banner would stick forever.
      setJustUnlocked(false);
    }
    prevNeedsReviewRef.current = needsReview;
  }, [needsReview]);

  useEffect(() => {
    isFullscreenRef.current = isFullscreen;
  }, [isFullscreen]);

  useEffect(() => {
    setSafeZoneHud(focusMode === "safezone-share");
  }, [focusMode]);

  // Notify 3D SolarSystemNav of the currently audible media element for real-time Web Audio reactivity
  useEffect(() => {
    const activeEl =
      audioMode === "raw" ? rawAudioVideoRef.current : mainVideoRef.current;
    onAudioSourceChange?.(activeEl, isPlaying && !isMuted);
  }, [audioMode, isFullscreen, isMuted, isPlaying, onAudioSourceChange]);

  useEffect(() => {
    return () => {
      onAudioSourceChange?.(null, false);
      // Player is unmounting: its two <video> elements go away with it, so the
      // AudioContexts pinned to them must be closed or they leak for good.
      releaseAudioRig(mainVideoRef.current);
      releaseAudioRig(rawAudioVideoRef.current);
    };
  }, [onAudioSourceChange]);

  // Preserve exact timestamp & playback state across portal mount/unmount when toggling fullscreen
  useEffect(() => {
    const pending = resumeStateRef.current;
    const main = mainVideoRef.current;
    const raw = rawAudioVideoRef.current;
    if (!pending || !main) return;
    resumeStateRef.current = null;

    main.muted = isMuted || audioMode === "raw";
    if (raw) {
      raw.muted = isMuted || audioMode === "studio";
    }

    const restore = () => {
      try {
        main.currentTime = pending.time;
        if (raw) {
          raw.currentTime = computeRawTarget(raw, peakStart, pending.time);
        }
      } catch {
        // Ignore seek while metadata loads
      }
      if (pending.playing) {
        main.play().catch(() => {});
        raw?.play().catch(() => {});
      }
    };

    if (main.readyState >= 1) {
      restore();
    } else {
      main.addEventListener("loadedmetadata", restore, { once: true });
    }
  }, [isFullscreen, audioMode, isMuted, peakStart]);

  useEffect(() => {
    const onFsChange = () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
      };
      const nativeActive = Boolean(
        doc.fullscreenElement || doc.webkitFullscreenElement
      );
      if (!nativeActive && isFullscreenRef.current) {
        const main = mainVideoRef.current;
        if (main) {
          resumeStateRef.current = {
            time: main.currentTime,
            playing: !main.paused,
          };
        }
        setIsFullscreen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isFullscreenRef.current) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const main = mainVideoRef.current;
        if (main) {
          resumeStateRef.current = {
            time: main.currentTime,
            playing: !main.paused,
          };
        }
        const doc = document as Document & {
          webkitExitFullscreen?: () => Promise<void> | void;
          webkitFullscreenElement?: Element | null;
        };
        if (doc.fullscreenElement && doc.exitFullscreen) {
          void doc.exitFullscreen().catch(() => {});
        } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
          try {
            void doc.webkitExitFullscreen();
          } catch {
            // Ignore
          }
        }
        setIsFullscreen(false);
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    // Capture phase ensures Escape exits fullscreen first without stepping out of the Moon workspace
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      document.removeEventListener("webkitfullscreenchange", onFsChange);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  const handleToggleFullscreen = async () => {
    const doc = document as Document & {
      webkitExitFullscreen?: () => Promise<void> | void;
      webkitFullscreenElement?: Element | null;
    };

    const main = mainVideoRef.current;
    if (main) {
      resumeStateRef.current = {
        time: main.currentTime,
        playing: !main.paused,
      };
    }

    if (isFullscreen || doc.fullscreenElement || doc.webkitFullscreenElement) {
      try {
        if (doc.fullscreenElement && doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
      } catch {
        // Ignore native exit errors
      }
      setIsFullscreen(false);
      return;
    }

    // Mount directly into document.body via createPortal so mobile/iOS Safari
    // is never trapped inside <aside>'s backdrop-filter / overflow-hidden block.
    setIsFullscreen(true);
  };

  useEffect(() => {
    const main = mainVideoRef.current;
    const raw = rawAudioVideoRef.current;
    if (!main || !raw) return;

    main.muted = isMuted || audioMode === "raw";
    raw.muted = isMuted || audioMode === "studio";

    const syncRawClock = () => {
      if (!raw || !main) return;
      const target = computeRawTarget(raw, peakStart, main.currentTime);
      if (Math.abs(raw.currentTime - target) > 0.14) {
        try {
          raw.currentTime = target;
        } catch {
          // Metadata still loading
        }
      }
    };

    syncRawClock();
    if (!main.paused && raw.paused) {
      raw.play().catch(() => {});
    }
  }, [audioMode, isMuted, peakStart]);

  const handleTogglePlay = async () => {
    const main = mainVideoRef.current;
    const raw = rawAudioVideoRef.current;
    if (!main) return;
    if (main.paused) {
      try {
        await main.play();
        setIsPlaying(true);
      } catch {
        // Autoplay blocked
      }
    } else {
      main.pause();
      raw?.pause();
      setIsPlaying(false);
    }
  };

  const handleTimeUpdate = () => {
    const main = mainVideoRef.current;
    const raw = rawAudioVideoRef.current;
    if (!main) return;
    setCurrentTime(main.currentTime);
    if (main.duration && Number.isFinite(main.duration)) {
      setDuration(main.duration);
    }
    if (raw && !main.paused) {
      const target = computeRawTarget(raw, peakStart, main.currentTime);
      if (Math.abs(raw.currentTime - target) > 0.2) {
        try {
          raw.currentTime = target;
        } catch {
          // Ignore seek while buffering
        }
      }
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const t = Number(e.target.value);
    const main = mainVideoRef.current;
    const raw = rawAudioVideoRef.current;
    if (main) {
      main.currentTime = t;
      setCurrentTime(t);
    }
    if (raw) {
      raw.currentTime = computeRawTarget(raw, peakStart, t);
    }
  };

  const shareCaption = `${job.audio_match.artist} — "${job.audio_match.track_title}" live from ${job.meta?.stage_label ?? "Main Stage"} | Studio-synced with EncoreCut #EncoreCut #LiveMusic`;

  const safeRenderedReelUrl =
    sanitizeMediaUrl(job.outputs.rendered_reel_url) ?? undefined;
  const safeRawVideoUrl =
    sanitizeMediaUrl(job.outputs.raw_video_url) ?? undefined;
  const safeStreamUrl =
    sanitizeExternalUrl(job.meta?.stream_url) ??
    `https://www.deezer.com/search/${encodeURIComponent(job.audio_match.artist)}`;
  const safeTicketUrl =
    sanitizeExternalUrl(job.meta?.ticket_url) ??
    "https://www.deezer.com/en/channels/live";

  const deliveryHref = (() => {
    const contact = job.fan.contact.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    const text = encodeURIComponent(
      `Your EncoreCut 9:16 studio-synced reel (${job.audio_match.artist} — ${job.audio_match.track_title}) is ready! ${shareCaption}`
    );
    if (job.fan.channel === "email" || contact.includes("@")) {
      return `mailto:${encodeURIComponent(contact)}?subject=${encodeURIComponent(`Your EncoreCut Reel — ${job.audio_match.artist}`)}&body=${text}`;
    }
    const digits = contact.replace(/[^0-9]/g, "");
    if (job.fan.channel === "sms") {
      return `sms:${encodeURIComponent(contact)}?body=${text}`;
    }
    return digits ? `https://wa.me/${digits}?text=${text}` : `https://wa.me/?text=${text}`;
  })();

  const hasLoudnessDelta =
    typeof job.meta?.raw_mean_db === "number" &&
    typeof job.meta?.mastered_mean_db === "number";

  const syncStatus = job.meta?.sync_status;
  const syncBadgeLabel =
    syncStatus === "locked"
      ? `PHASE LOCKED +${job.audio_match.sync_offset_sec.toFixed(2)}s${typeof job.meta?.sync_confidence === "number" ? ` (${Math.round(job.meta.sync_confidence * 100)}%)` : ""}`
      : syncStatus === "outside_preview_window"
        ? "SMART SYNC GUARD · LIVE EQ RESCUE"
        : syncStatus === "manual_offset"
          ? `MANUAL SYNC +${job.audio_match.sync_offset_sec.toFixed(2)}s`
          : syncStatus === "eq_original" || job.meta?.audio_mode === "eq_master"
            ? "1:1 LIVE LIP-SYNC · EQ MASTER"
            : `SYNC +${job.audio_match.sync_offset_sec.toFixed(2)}s`;

  const handleCopyCaption = async () => {
    try {
      await navigator.clipboard.writeText(shareCaption);
      setCaptionCopied(true);
      setTimeout(() => setCaptionCopied(false), 1800);
    } catch {
      // Ignore
    }
  };

  const handleNativeShare = async () => {
    setShareStatus("Preparing video...");
    try {
      if (typeof navigator !== "undefined" && navigator.share) {
        if (safeRenderedReelUrl) {
          try {
            const res = await fetch(safeRenderedReelUrl);
            const blob = await res.blob();
            const file = new File([blob], `${job.job_id}-encorecut-reel.mp4`, {
              type: "video/mp4",
            });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
              await navigator.share({
                title: `${job.audio_match.artist} — ${job.audio_match.track_title} | EncoreCut`,
                text: shareCaption,
                files: [file],
              });
              setShareStatus("Shared");
              setTimeout(() => setShareStatus(null), 2500);
              return;
            }
          } catch {
            // Fall back to link share or direct download
          }
        }

        await navigator.share({
          title: `${job.audio_match.artist} — ${job.audio_match.track_title} | EncoreCut`,
          text: shareCaption,
          url: window.location.href,
        });
        setShareStatus("Link shared");
        setTimeout(() => setShareStatus(null), 2500);
        return;
      }

      if (!safeRenderedReelUrl) {
        setShareStatus(null);
        return;
      }
      const a = document.createElement("a");
      a.href = safeRenderedReelUrl;
      a.download = `${job.job_id}-encorecut-reel.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setShareStatus("Download started");
      setTimeout(() => setShareStatus(null), 2500);
    } catch {
      setShareStatus(null);
    }
  };

  const isStackedFocus = focusMode !== "full";
  const studioPillLabel =
    job.meta?.audio_mode === "eq_master"
      ? "EQ MASTERED"
      : job.meta?.audio_mode === "replace"
        ? "STUDIO REPLACE"
        : "STUDIO MASTER";

  const renderVideoStage = (portalFs: boolean) => (
    <div
      ref={videoStageRef}
      className={`encorecut-video-stage relative flex w-full items-center justify-center overflow-hidden bg-black ${
        portalFs
          ? "encorecut-video-stage-fs"
          : `rounded-[26px] border border-white/20 shadow-[0_32px_90px_-20px_rgba(0,0,0,0.95)] ${
              focusMode === "safezone-share"
                ? "max-w-[160px] sm:max-w-[195px]"
                : focusMode === "watch-ab"
                  ? "max-w-[168px] sm:max-w-[244px]"
                  : ""
            }`
      }`}
    >
      <div className="encorecut-video-frame relative aspect-[9/16] w-full overflow-hidden bg-black">
        <video
          ref={mainVideoRef}
          src={safeRenderedReelUrl}
          crossOrigin="anonymous"
          muted={isMuted || audioMode === "raw"}
          playsInline
          loop
          preload="auto"
          onTimeUpdate={handleTimeUpdate}
          onPlay={() => {
            setIsPlaying(true);
            const raw = rawAudioVideoRef.current;
            if (raw && mainVideoRef.current) {
              try {
                raw.currentTime = computeRawTarget(
                  raw,
                  peakStart,
                  mainVideoRef.current.currentTime
                );
              } catch {
                // Ignore seek before metadata
              }
              raw.play().catch(() => {});
            }
          }}
          onPause={() => {
            setIsPlaying(false);
            rawAudioVideoRef.current?.pause();
          }}
          onClick={handleTogglePlay}
          className="h-full w-full cursor-pointer bg-black object-contain"
        />

        <video
          ref={rawAudioVideoRef}
          src={safeRawVideoUrl}
          crossOrigin="anonymous"
          playsInline
          loop
          muted={isMuted || audioMode === "studio"}
          preload="metadata"
          className="hidden bg-black object-contain"
        />

        {/* Pending Artist Clearance Preview Badge */}
        {needsReview && (
          <div className="pointer-events-none absolute top-3 right-3 left-3 z-20 flex items-center justify-center gap-1.5 rounded-full border border-[#FF4D1C]/70 bg-black/80 px-3 py-1.5 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase text-[#FF4D1C] backdrop-blur-md">
            <Lock className="h-3 w-3 shrink-0" />
            <span>Preview Only · Awaiting Artist Sign-Off</span>
          </div>
        )}

        {/* Live SSE Unlock Confirmation Banner */}
        {justUnlocked && !needsReview && (
          <div className="pointer-events-none absolute top-3 right-3 left-3 z-20 flex items-center justify-center gap-1.5 rounded-full border border-[#D9FF00]/80 bg-[#07070A]/90 px-3 py-1.5 font-mono-tech text-[9px] font-bold tracking-[0.12em] uppercase text-[#D9FF00] backdrop-blur-md">
            <CheckCircle2 className="h-3 w-3 shrink-0" />
            <span>Approved Live · HD Export Unlocked</span>
          </div>
        )}

        {/* Cross-Platform Safe-Zone Overlay */}
        {safeZoneHud && (
          <div className="pointer-events-none absolute inset-0 z-10">
            <div
              style={{ height: "8.33%" }}
              className="flex items-center justify-center border-b border-dashed border-[#FF4D1C] bg-[#FF4D1C]/22 px-2 text-center font-mono-tech text-[9px] font-bold text-white"
            >
              TOP SAFE MARGIN 160px
            </div>
            <div style={{ height: "70.84%" }} className="flex w-full">
              <div
                style={{ width: "6.48%" }}
                className="border-r border-dashed border-[#FF4D1C] bg-[#FF4D1C]/18"
              />
              <div className="relative flex-1 border-2 border-dashed border-[#D9FF00]/90">
                <span className="absolute right-1.5 bottom-1.5 rounded bg-black/85 px-1.5 py-0.5 font-mono-tech text-[9px] font-bold text-[#D9FF00]">
                  SAFE BOX 870×1360
                </span>
              </div>
              <div
                style={{ width: "12.96%" }}
                className="flex flex-col items-center justify-end gap-4 border-l border-dashed border-[#FF4D1C] bg-[#FF4D1C]/22 pb-4 text-white/80"
              >
                <Heart className="h-4 w-4" />
                <MessageCircle className="h-4 w-4" />
                <Share2 className="h-4 w-4" />
                <Music className="h-4 w-4" />
              </div>
            </div>
            <div
              style={{ height: "20.83%" }}
              className="flex flex-col justify-between border-t border-dashed border-[#FF4D1C] bg-[#FF4D1C]/22 p-2 font-mono-tech text-[9px] font-bold text-white"
            >
              <span>BOTTOM SAFE MARGIN 400px</span>
            </div>
          </div>
        )}

        {!isPlaying && (
          <button
            type="button"
            onClick={handleTogglePlay}
            className="absolute inset-0 z-10 flex items-center justify-center bg-black/20 transition hover:bg-black/10 cursor-pointer"
            aria-label="Play 9:16 Concert Reel"
          >
            <div className="glass-overlay-pill flex h-16 w-16 items-center justify-center rounded-full text-[#D9FF00] transition-transform hover:scale-105">
              <Play className="ml-0.5 h-7 w-7 fill-current" />
            </div>
          </button>
        )}
      </div>

      {/* Fullscreen Portal Chrome: Crisp Exit Button + Compact Bottom Controls */}
      {portalFs && (
        <>
          <div className="fixed top-4 right-3 left-3 z-30 flex items-center justify-between gap-2 pointer-events-none sm:right-4 sm:left-4">
            <div className="glass-overlay-pill pointer-events-auto inline-flex shrink-0 items-center gap-0.5 rounded-full p-1 sm:gap-1">
              <button
                type="button"
                onClick={() => setAudioMode("raw")}
                className={`rounded-full px-2 py-1.5 text-[10px] font-bold tracking-wide whitespace-nowrap transition-all cursor-pointer sm:px-2.5 sm:py-1 ${
                  audioMode === "raw"
                    ? "bg-[#FF4D1C] text-[#07070A]"
                    : "text-[#D1D5DB] hover:text-white"
                }`}
              >
                RAW MIC
              </button>
              <button
                type="button"
                onClick={() => setAudioMode("studio")}
                className={`rounded-full px-2 py-1.5 text-[10px] font-bold tracking-wide whitespace-nowrap transition-all cursor-pointer sm:px-2.5 sm:py-1 ${
                  audioMode === "studio"
                    ? "bg-[#D9FF00] text-[#07070A]"
                    : "text-[#D1D5DB] hover:text-white"
                }`}
              >
                {studioPillLabel}
              </button>
            </div>

            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="glass-overlay-pill pointer-events-auto inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-3 py-2 text-[11px] font-semibold whitespace-nowrap text-white hover:bg-white/20 cursor-pointer sm:px-4 sm:text-xs"
              aria-label="Exit Fullscreen"
            >
              <Minimize2 className="pointer-events-none h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              <span>Exit Fullscreen</span>
            </button>
          </div>

          <div className="fixed right-4 bottom-5 left-4 z-30 mx-auto max-w-sm pointer-events-auto">
            <div className="glass-overlay-pill flex w-full items-center gap-2.5 rounded-full px-3.5 py-2.5">
              <button
                type="button"
                onClick={handleTogglePlay}
                className="text-[#F7F7F2] hover:text-[#D9FF00] cursor-pointer"
                aria-label={isPlaying ? "Pause" : "Play"}
              >
                {isPlaying ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={duration || 12}
                step={0.05}
                value={currentTime}
                onChange={handleSeek}
                aria-label="Seek reel playback"
                className="h-1 min-w-0 flex-1 accent-[#D9FF00] cursor-pointer"
              />
              <span className="font-mono-tech text-[11px] text-[#D1D5DB]">
                {currentTime.toFixed(1)}s / {duration.toFixed(1)}s
              </span>
              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                className="text-[#D1D5DB] hover:text-white cursor-pointer"
                aria-label={isMuted ? "Unmute" : "Mute"}
              >
                {isMuted ? (
                  <VolumeX className="h-4 w-4 text-[#FF4D1C]" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setSafeZoneHud((v) => !v)}
                className={`cursor-pointer transition-colors ${
                  safeZoneHud
                    ? "text-[#D9FF00]"
                    : "text-[#D1D5DB] hover:text-white"
                }`}
                aria-label="Toggle TikTok / Reels Safe-Zone Guide"
                title="Safe-Zone Guide"
              >
                <Eye className="h-4 w-4" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );

  return (
    <div
      className={
        isStackedFocus
          ? "pointer-events-auto flex w-full flex-col items-center gap-2.5 sm:gap-4"
          : "pointer-events-auto mx-auto flex w-full max-w-4xl flex-col items-center gap-5 lg:flex-row lg:items-center lg:justify-end lg:gap-8"
      }
    >
      {/* Floating Liquid-Glass 9:16 Cinema Frame */}
      <div className="flex w-full max-w-[310px] flex-col items-center">
        {/* Reactive A/B Audio Audition Pill */}
        <div
          data-tour="cinema-ab"
          className="glass-pill mb-2 grid w-full grid-cols-2 gap-1 rounded-full p-1"
        >
          <button
            type="button"
            onClick={() => setAudioMode("raw")}
            className={`flex items-center justify-center gap-1 rounded-full px-2 py-1.5 text-[10px] font-bold tracking-wide whitespace-nowrap transition-all cursor-pointer ${
              audioMode === "raw"
                ? "bg-[#FF4D1C] text-[#07070A] shadow-[0_0_20px_-4px_rgba(255,77,28,0.65)]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            <span className="flex h-3 items-end gap-[2px]" aria-hidden="true">
              {[0.55, 1.0, 0.72, 0.9].map((h, idx) => (
                <span
                  key={idx}
                  className={
                    audioMode === "raw" && isPlaying ? "eq-live-bar" : ""
                  }
                  style={{
                    width: "2.5px",
                    height: `${Math.round(h * 11)}px`,
                    borderRadius: "2px",
                    backgroundColor:
                      audioMode === "raw" ? "#07070A" : "#FF4D1C",
                    animationDelay: `${idx * 0.09}s`,
                    opacity: audioMode === "raw" ? 0.95 : 0.45,
                  }}
                />
              ))}
            </span>
            <span>RAW MIC</span>
          </button>
          <button
            type="button"
            onClick={() => setAudioMode("studio")}
            className={`flex items-center justify-center gap-1 rounded-full px-2 py-1.5 text-[10px] font-bold tracking-wide whitespace-nowrap transition-all cursor-pointer ${
              audioMode === "studio"
                ? "bg-[#D9FF00] text-[#07070A] shadow-[0_0_22px_-4px_rgba(217,255,0,0.6)]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            <span className="flex h-3 items-end gap-[2px]" aria-hidden="true">
              {[0.65, 0.95, 0.75, 1.0].map((h, idx) => (
                <span
                  key={idx}
                  className={
                    audioMode === "studio" && isPlaying ? "eq-live-bar" : ""
                  }
                  style={{
                    width: "2.5px",
                    height: `${Math.round(h * 11)}px`,
                    borderRadius: "2px",
                    backgroundColor:
                      audioMode === "studio" ? "#07070A" : "#00E5FF",
                    animationDelay: `${idx * 0.11}s`,
                    opacity: audioMode === "studio" ? 0.95 : 0.5,
                  }}
                />
              ))}
            </span>
            <span>{studioPillLabel}</span>
          </button>
        </div>

        {/* 9:16 Video Stage: portaled into document.body when fullscreen so <aside> backdrop-filter never clips it */}
        {isFullscreen && typeof document !== "undefined" ? (
          <>
            <div
              className={`flex aspect-[9/16] w-full items-center justify-center rounded-[26px] border border-white/15 bg-black/80 ${
                focusMode === "safezone-share"
                  ? "max-w-[160px] sm:max-w-[195px]"
                  : focusMode === "watch-ab"
                    ? "max-w-[168px] sm:max-w-[244px]"
                    : ""
              }`}
            >
              <span className="font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                Fullscreen Active
              </span>
            </div>
            {createPortal(renderVideoStage(true), document.body)}
          </>
        ) : (
          renderVideoStage(false)
        )}

        {/* Compact Floating Transport Pill */}
        <div className="glass-pill mt-2 flex w-full items-center gap-2.5 rounded-full px-3.5 py-2 sm:mt-2.5">
          <button
            type="button"
            onClick={handleTogglePlay}
            className="text-[#F7F7F2] hover:text-[#D9FF00] cursor-pointer"
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="h-4 w-4" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={duration || 12}
            step={0.05}
            value={currentTime}
            onChange={handleSeek}
            aria-label="Seek reel playback"
            className="h-1 min-w-0 flex-1 accent-[#D9FF00] cursor-pointer"
          />
          <span className="font-mono-tech text-[11px] text-[#9CA3AF]">
            {currentTime.toFixed(1)}s / {duration.toFixed(1)}s
          </span>
          <button
            type="button"
            onClick={() => setIsMuted((m) => !m)}
            className="text-[#9CA3AF] hover:text-white cursor-pointer"
            aria-label={isMuted ? "Unmute" : "Mute"}
          >
            {isMuted ? (
              <VolumeX className="h-4 w-4 text-[#FF4D1C]" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
          </button>
          {focusMode !== "safezone-share" && (
            <button
              type="button"
              onClick={() => setSafeZoneHud((v) => !v)}
              className={`cursor-pointer transition-colors ${
                safeZoneHud ? "text-[#D9FF00]" : "text-[#9CA3AF] hover:text-white"
              }`}
              aria-label="Toggle TikTok / Reels Safe-Zone Guide"
              title="Safe-Zone Guide"
            >
              <Eye className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleFullscreen}
            className="text-[#9CA3AF] hover:text-[#D9FF00] cursor-pointer"
            aria-label={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
            title="Fullscreen"
          >
            {isFullscreen ? (
              <Minimize2 className="pointer-events-none h-4 w-4 text-[#D9FF00]" />
            ) : (
              <Maximize2 className="pointer-events-none h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Minimal Focused Actions Panel */}
      {focusMode === "watch-ab" ? (
        <div className="w-full space-y-2.5">
          {justUnlocked && !needsReview && (
            <div className="flex items-center gap-2 rounded-xl border border-[#D9FF00]/50 bg-[#D9FF00]/10 px-3 py-2 text-xs font-semibold text-[#D9FF00]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Cleared by Artist Desk! HD download &amp; delivery unlocked live.</span>
            </div>
          )}

          {syncStatus === "outside_preview_window" && (
            <div className="rounded-xl border border-[#00E5FF]/40 bg-[#00E5FF]/10 px-3 py-2.5 text-[11px] leading-relaxed text-[#E6FAFF]">
              <div className="flex items-center gap-1.5 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase text-[#00E5FF]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>Smart Sync Guard · Protected Lip-Sync</span>
              </div>
              <p className="mt-1 text-[#CBD5E1]">
                {job.meta?.sync_note ??
                  "Deezer's 30s preview covers a different section of this song than your video, so EncoreCut applied 5-band Rescue EQ & -14 LUFS mastering to keep your real live audio in exact lip-sync."}
              </p>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3.5 py-2.5">
            <div className="min-w-0">
              <div
                className={`font-mono-tech text-[10px] font-bold tracking-[0.18em] uppercase ${
                  needsReview ? "text-[#FF4D1C]" : "text-[#D9FF00]"
                }`}
              >
                {needsReview ? "Pending Artist Approval" : syncBadgeLabel}
              </div>
              <div className="truncate text-sm font-bold text-[#F7F7F2]">
                {job.audio_match.artist} — {job.audio_match.track_title}
              </div>
              {hasLoudnessDelta && (
                <div className="mt-0.5 font-mono-tech text-[10px] text-[#00E5FF]">
                  RAW {job.meta!.raw_mean_db!.toFixed(1)} dB → MASTERED{" "}
                  {job.meta!.mastered_mean_db!.toFixed(1)} dB
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {onOpenShare && (
                <button
                  type="button"
                  onClick={onOpenShare}
                  className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-bold uppercase cursor-pointer ${
                    needsReview
                      ? "border border-[#FF4D1C]/50 bg-[#FF4D1C]/15 text-[#FF4D1C]"
                      : "liquid-cta"
                  }`}
                >
                  {needsReview ? (
                    <Lock className="h-3 w-3" />
                  ) : (
                    <Share2 className="h-3 w-3" />
                  )}
                  {needsReview ? "Gate" : "Share"}
                </button>
              )}
              <button
                type="button"
                onClick={onReset}
                className="glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[11px] font-semibold text-[#9CA3AF] hover:text-white cursor-pointer"
                title="Capture another clip"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          className={`w-full space-y-4 ${
            isStackedFocus ? "" : "glass-panel max-w-sm p-6"
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div
                className={`font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase ${
                  needsReview ? "text-[#FF4D1C]" : "text-[#00E5FF]"
                }`}
              >
                {needsReview
                  ? "Rights Gate · Awaiting Approval"
                  : safeZoneHud
                    ? "870×1360 Safe-Zone HUD Active"
                    : "9:16 Export Ready"}
              </div>
              <h2 className="mt-0.5 truncate text-xl font-bold uppercase tracking-tight text-[#F7F7F2]">
                {job.audio_match.artist}
              </h2>
              <p className="truncate text-xs text-[#9CA3AF]">
                {job.audio_match.track_title} •{" "}
                {job.meta?.stage_label ?? job.fan.stage_qr}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSafeZoneHud((v) => !v)}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-bold transition-colors cursor-pointer ${
                safeZoneHud
                  ? "bg-[#D9FF00] text-[#07070A]"
                  : "glass-pill text-[#9CA3AF] hover:text-white"
              }`}
            >
              <Eye className="h-3 w-3" />
              {safeZoneHud ? "HUD On" : "HUD Off"}
            </button>
          </div>

          {needsReview ? (
            <div className="rounded-2xl border border-[#FF4D1C]/45 bg-[#FF4D1C]/10 p-3.5 text-xs">
              <div className="flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase text-[#FF4D1C]">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>HD Export Locked Pending Artist Clearance</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-[#F7F7F2]/80">
                {job.meta?.review_reason ??
                  "Flagged for manual artist approval. Approve this clip in the War Room to unlock HD export & fan delivery live."}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {justUnlocked && (
                <div className="flex items-center gap-2 rounded-xl border border-[#D9FF00]/50 bg-[#D9FF00]/10 px-3 py-2 text-xs font-semibold text-[#D9FF00]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Approved in War Room! Reel unlocked live.</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleNativeShare}
                  className="liquid-cta flex items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-xs font-bold uppercase cursor-pointer"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  Share Reel
                </button>
                <a
                  href={safeRenderedReelUrl ?? "#"}
                  download={`${job.job_id}-encorecut-reel.mp4`}
                  className="glass-pill flex items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-xs font-semibold text-[#F7F7F2] hover:bg-white/15"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download MP4
                </a>
              </div>
              {job.fan.contact.trim() &&
                job.fan.contact.trim() !== "[redacted]" && (
                <a
                  href={deliveryHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="glass-inset flex w-full items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-[#00E5FF] transition-colors hover:border-[#00E5FF]/50 hover:text-white"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>
                    Deliver via {job.fan.channel.toUpperCase()} (
                    {job.fan.contact.trim()})
                  </span>
                </a>
              )}
            </div>
          )}

          {shareStatus && (
            <p className="text-center font-mono-tech text-[11px] text-[#D9FF00]">
              {shareStatus}
            </p>
          )}

          {/* Audio Chain, Loudness Proof, Caption & Links */}
          <div className="glass-inset space-y-2.5 p-3.5 text-xs">
            <div className="flex items-center justify-between text-[#9CA3AF]">
              <span>Audio Mode</span>
              <span className="font-mono-tech font-semibold text-[#D9FF00]">
                {job.meta?.audio_mode === "eq_master"
                  ? "EQ Master Original"
                  : job.meta?.crowd_bed_pct && job.meta.crowd_bed_pct > 0
                    ? `Studio + ${job.meta.crowd_bed_pct}% Crowd`
                    : "100% Studio Replace"}
              </span>
            </div>
            {hasLoudnessDelta && (
              <div className="flex items-center justify-between text-[#9CA3AF]">
                <span>Loudness Delta</span>
                <span className="font-mono-tech font-semibold text-[#00E5FF]">
                  {job.meta!.raw_mean_db!.toFixed(1)} dB →{" "}
                  {job.meta!.mastered_mean_db!.toFixed(1)} dB
                </span>
              </div>
            )}
            <div className="flex items-center justify-between text-[#9CA3AF]">
              <span>Viral Score · Sync</span>
              <span className="font-mono-tech text-[#F7F7F2]">
                {job.video_analysis.viral_score}/100 ·{" "}
                {syncStatus === "outside_preview_window" ||
                syncStatus === "eq_original" ||
                job.meta?.audio_mode === "eq_master"
                  ? "1:1 Live"
                  : `+${job.audio_match.sync_offset_sec.toFixed(2)}s`}
              </span>
            </div>
            {syncStatus === "outside_preview_window" && job.meta?.sync_note && (
              <div className="flex items-start gap-2 rounded-lg border border-[#00E5FF]/30 bg-[#00E5FF]/10 px-2.5 py-2 text-[11px] leading-snug text-[#CBD5E1]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#00E5FF]" />
                <span>{job.meta.sync_note}</span>
              </div>
            )}
            <div className="font-mono-tech truncate text-[10px] text-[#00E5FF]">
              {formatMasteringChain(job.meta?.mastering_chain)}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleCopyCaption}
                className="glass-pill inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold text-[#D9FF00] cursor-pointer"
              >
                {captionCopied ? (
                  <>
                    <Check className="h-3 w-3" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copy Caption
                  </>
                )}
              </button>
              <a
                href={safeStreamUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="glass-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-medium text-[#F7F7F2]"
              >
                <Music className="h-3 w-3 text-[#00E5FF]" />
                Stream
                <ExternalLink className="h-2.5 w-2.5 opacity-60" />
              </a>
              <a
                href={safeTicketUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="glass-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-medium text-[#F7F7F2]"
              >
                <Ticket className="h-3 w-3 text-[#FF4D1C]" />
                Live
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
