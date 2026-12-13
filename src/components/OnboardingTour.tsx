"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  Film,
  Radio,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";

const STORAGE_KEY = "encorecut_onboarding_v1_done";

interface TourStep {
  id: string;
  tag: string;
  title: string;
  accent: string;
  icon: "welcome" | "capture" | "cinema" | "war-feed" | "navigate";
  description: string;
  highlights?: Array<{ label: string; detail: string }>;
}

const TOUR_STEPS: readonly TourStep[] = [
  {
    id: "welcome",
    tag: "SYSTEM BRIEF",
    title: "Welcome to EncoreCut",
    accent: "#D9FF00",
    icon: "welcome",
    description:
      "Turn noisy concert phone clips into studio-mastered 9:16 reels right in your browser—click any planet or the bottom dock to launch a station.",
  },
  {
    id: "capture-audio",
    tag: "STATION 01",
    title: "01 CAPTURE & AUDIO LAB",
    accent: "#D9FF00",
    icon: "capture",
    description:
      "Drop a concert clip, pick studio EQ mastering or track sync, and upgrade blown-out mic audio in seconds.",
  },
  {
    id: "reel-cinema",
    tag: "STATION 02",
    title: "02 REEL CINEMA",
    accent: "#00E5FF",
    icon: "cinema",
    description:
      "Preview cinema-grade 9:16 reels and toggle A/B LISTEN to hear raw concert mic vs. studio master live.",
  },
  {
    id: "war-room-pulse",
    tag: "STATIONS 03 & 04",
    title: "03 WAR ROOM & 04 PULSE FEED",
    accent: "#FF5500",
    icon: "war-feed",
    description:
      "Publish vertical reels to fans in Pulse Feed or cut multi-clip festival recaps and track stats in War Room.",
  },
  {
    id: "navigate-fast",
    tag: "FLIGHT CONTROLS",
    title: "Navigate Fast",
    accent: "#00E5FF",
    icon: "navigate",
    description:
      "Jump between stations and dial in smooth 3D playback from any screen with three quick controls:",
    highlights: [
      { label: "MAP (M)", detail: "Instant System & Multiverse jumps" },
      { label: "← BACK (Esc)", detail: "Return to Solar System orbit" },
      { label: "Quality toggle", detail: "Smooth performance on any device" },
    ],
  },
] as const;

function readOnboardingDone(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return Boolean(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return true;
  }
}

function markOnboardingDone(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function StepIcon({
  kind,
  accent,
}: {
  kind: TourStep["icon"];
  accent: string;
}) {
  const cls = "h-4 w-4 shrink-0";
  const style = { color: accent };
  switch (kind) {
    case "welcome":
      return <Sparkles className={cls} style={style} />;
    case "capture":
      return <SlidersHorizontal className={cls} style={style} />;
    case "cinema":
      return <Film className={cls} style={style} />;
    case "war-feed":
      return <Radio className={cls} style={style} />;
    case "navigate":
      return <Compass className={cls} style={style} />;
  }
}

export function OnboardingTour() {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [helpSlot, setHelpSlot] = useState<HTMLElement | null>(null);
  const openRef = useRef(false);
  openRef.current = open;

  const dismissTour = useCallback(() => {
    markOnboardingDone();
    setOpen(false);
  }, []);

  const replayTour = useCallback(() => {
    setStepIndex(0);
    setOpen(true);
  }, []);

  useEffect(() => {
    setMounted(true);
    if (!readOnboardingDone()) {
      setStepIndex(0);
      setOpen(true);
    }
    const syncSlot = () => {
      const el = document.getElementById("encorecut-hud-help-slot");
      setHelpSlot((prev) => (prev === el ? prev : el));
    };
    syncSlot();
    const mo = new MutationObserver(syncSlot);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);

  // Registered once on mount in capture phase before EncoreCutSolarApp so Escape
  // closes only this guide when open and never interferes with app keys when closed.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!openRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        dismissTour();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setStepIndex((prev) =>
          prev < TOUR_STEPS.length - 1 ? prev + 1 : prev
        );
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setStepIndex((prev) => (prev > 0 ? prev - 1 : prev));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dismissTour]);

  const totalSteps = TOUR_STEPS.length;
  const current = TOUR_STEPS[stepIndex] ?? TOUR_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;
  const progressPct = ((stepIndex + 1) / totalSteps) * 100;

  return (
    <>
      {/* '?' replay trigger portaled into the unified collision-proof bottom HUD shell */}
      {mounted &&
        helpSlot &&
        createPortal(
          <button
            type="button"
            onClick={replayTour}
            aria-label="Open onboarding guide"
            title="Quick Guide"
            data-onboarding-trigger="true"
            className={`pointer-events-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/12 bg-[#07070A]/75 font-mono-tech text-[11px] font-medium leading-none text-[#9CA3AF] backdrop-blur-md transition-colors duration-200 hover:border-white/25 hover:bg-white/[0.06] hover:text-[#F7F7F2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00E5FF] cursor-pointer sm:h-9 sm:w-9 ${
              open ? "pointer-events-none opacity-0" : "opacity-100"
            }`}
          >
            ?
          </button>,
          helpSlot
        )}

      {mounted &&
        open &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="onboarding-step-title"
            data-onboarding-modal="true"
            data-onboarding-step={stepIndex + 1}
            style={{ position: "fixed", inset: 0, zIndex: 9995 }}
            className="flex items-center justify-center bg-[#07070A]/65 p-4 backdrop-blur-[6px]"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                dismissTour();
              }
            }}
          >
            <div className="relative w-full max-w-[440px] overflow-hidden rounded-2xl border border-white/15 bg-[#0A0B10]/92 text-[#F7F7F2] shadow-[0_24px_80px_rgba(0,0,0,0.85)] backdrop-blur-2xl">
              {/* Thin top Timecode Cyan progress bar */}
              <div className="h-[2px] w-full bg-white/10">
                <div
                  className="h-full bg-[#00E5FF] shadow-[0_0_12px_rgba(0,229,255,0.75)] transition-all duration-300 ease-out"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              {/* Header row: Timecode Cyan step counter + Skip */}
              <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5 sm:px-6">
                <div className="flex items-center gap-2.5 font-mono-tech text-[11px] font-bold tracking-[0.18em] uppercase">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#00E5FF] shadow-[0_0_8px_#00E5FF]" />
                  <span className="text-[#00E5FF]">
                    {stepIndex + 1}/{totalSteps}
                  </span>
                  <span className="text-white/25">·</span>
                  <span className="text-[#9CA3AF]">{current.tag}</span>
                </div>

                <button
                  type="button"
                  onClick={dismissTour}
                  data-onboarding-skip="true"
                  className="inline-flex items-center gap-1.5 font-mono-tech text-[10px] font-semibold tracking-[0.16em] uppercase text-[#9CA3AF] transition-colors hover:text-[#F7F7F2] cursor-pointer"
                >
                  <span>Skip</span>
                  <kbd className="hidden rounded border border-white/15 bg-white/[0.04] px-1.5 py-0.5 text-[9px] text-[#9CA3AF] sm:inline">
                    ESC
                  </kbd>
                </button>
              </div>

              {/* Step body */}
              <div className="space-y-3.5 px-5 py-5 sm:px-6 sm:py-6">
                <div className="flex items-center gap-2.5">
                  <span
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/[0.04]"
                    aria-hidden="true"
                  >
                    <StepIcon kind={current.icon} accent={current.accent} />
                  </span>
                  <h2
                    id="onboarding-step-title"
                    className="text-lg font-bold leading-tight tracking-tight text-[#F7F7F2] sm:text-xl"
                  >
                    {current.title}
                  </h2>
                </div>

                <p className="text-sm leading-relaxed text-[#F7F7F2]/88">
                  {current.id === "reel-cinema" ? (
                    <>
                      Preview cinema-grade 9:16 reels and toggle{" "}
                      <span className="font-mono-tech text-xs font-bold tracking-[0.08em] text-[#00E5FF]">
                        A/B LISTEN
                      </span>{" "}
                      to hear raw concert mic vs. studio master live.
                    </>
                  ) : (
                    current.description
                  )}
                </p>

                {current.highlights && (
                  <ul className="space-y-2 border-t border-white/10 pt-3.5">
                    {current.highlights.map((item) => (
                      <li
                        key={item.label}
                        className="flex items-baseline justify-between gap-3 text-xs"
                      >
                        <span className="shrink-0 rounded border border-white/15 bg-white/[0.05] px-2 py-0.5 font-mono-tech text-[10px] font-bold tracking-[0.08em] text-[#00E5FF]">
                          {item.label}
                        </span>
                        <span className="text-right text-[#D1D5DB]">
                          {item.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Footer: step dots + Back / Next (Launch EncoreCut) */}
              <div className="flex items-center justify-between gap-3 border-t border-white/10 px-5 py-3.5 sm:px-6">
                <div
                  className="flex items-center gap-1.5"
                  role="tablist"
                  aria-label="Onboarding steps"
                >
                  {TOUR_STEPS.map((s, idx) => {
                    const isActive = idx === stepIndex;
                    const isDone = idx < stepIndex;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        aria-label={`Go to step ${idx + 1}: ${s.title}`}
                        onClick={() => setStepIndex(idx)}
                        className={`h-1.5 rounded-full transition-all cursor-pointer ${
                          isActive
                            ? "w-5 bg-[#00E5FF] shadow-[0_0_8px_rgba(0,229,255,0.65)]"
                            : isDone
                              ? "w-1.5 bg-[#00E5FF]/55 hover:bg-[#00E5FF]/80"
                              : "w-1.5 bg-white/20 hover:bg-white/40"
                        }`}
                      />
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  {!isFirst && (
                    <button
                      type="button"
                      onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
                      data-onboarding-back="true"
                      className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.03] px-3.5 font-mono-tech text-[11px] font-bold tracking-[0.12em] uppercase text-[#F7F7F2] transition-colors hover:border-white/35 hover:bg-white/[0.07] cursor-pointer"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>Back</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      if (isLast) {
                        dismissTour();
                      } else {
                        setStepIndex((prev) =>
                          Math.min(totalSteps - 1, prev + 1)
                        );
                      }
                    }}
                    data-onboarding-next="true"
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#D9FF00] px-4 font-mono-tech text-[11px] font-bold tracking-[0.12em] uppercase text-[#07070A] shadow-[0_0_20px_rgba(217,255,0,0.3)] transition-all hover:bg-[#E4FF4D] hover:shadow-[0_0_26px_rgba(217,255,0,0.45)] cursor-pointer"
                  >
                    <span>{isLast ? "Launch EncoreCut" : "Next"}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
