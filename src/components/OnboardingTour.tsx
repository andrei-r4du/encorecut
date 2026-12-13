"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import {
  INTERACTIVE_TOUR_STEPS,
  getTourStep,
  hasTourCompleted,
  markTourCompleted,
  type TourPlacement,
  type TourPlanetId,
} from "@/lib/tour/tour-steps";
import {
  attachTourKeyboardListeners,
  computeSpotlightRect,
  computeTooltipPosition,
  createInitialTourState,
  isRenderableRect,
  observeTargetRect,
  resolveTourSelector,
  tourReducer,
  waitForTarget,
  type RectLike,
  type TooltipSize,
  type ViewportSize,
} from "@/lib/tour/tour-engine";

export interface OnboardingTourProps {
  /** Whether to auto-start Step 1 on first visit after the 3D scene settles. */
  autoStart?: boolean;
  /** Navigates EncoreCut into a planet/moon station or back to orbit (`null`). */
  onNavigateStation: (planetId: TourPlanetId, moonId?: string | null) => void;
}

const FIRST_VISIT_SETTLE_MS = 800;
const TARGET_WAIT_TIMEOUT_MS = 3000;
const TOOLTIP_DEFAULT_HEIGHT = 188;

function readViewport(): ViewportSize {
  if (typeof window === "undefined") return { width: 1440, height: 900 };
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

function getArrowStyle(
  arrowSide: TourPlacement,
  arrowOffset: number
): React.CSSProperties {
  const half = 6;
  switch (arrowSide) {
    case "bottom":
      return { left: `${arrowOffset - half}px`, bottom: `-${half}px` };
    case "top":
      return { left: `${arrowOffset - half}px`, top: `-${half}px` };
    case "right":
      return { top: `${arrowOffset - half}px`, right: `-${half}px` };
    case "left":
      return { top: `${arrowOffset - half}px`, left: `-${half}px` };
  }
}

function getArrowBorderClass(arrowSide: TourPlacement): string {
  switch (arrowSide) {
    case "bottom":
      return "border-r border-b";
    case "top":
      return "border-l border-t";
    case "right":
      return "border-t border-r";
    case "left":
      return "border-b border-l";
  }
}

export function OnboardingTour({
  autoStart = true,
  onNavigateStation,
}: OnboardingTourProps) {
  const maskId = useId().replace(/:/g, "");
  const [mounted, setMounted] = useState(false);
  const [helpSlot, setHelpSlot] = useState<HTMLElement | null>(null);
  const [viewport, setViewport] = useState<ViewportSize>(() => readViewport());
  const [targetRect, setTargetRect] = useState<RectLike | null>(null);
  const [targetRetryTick, setTargetRetryTick] = useState(0);
  const [tooltipSize, setTooltipSize] = useState<TooltipSize>({
    width: 340,
    height: TOOLTIP_DEFAULT_HEIGHT,
  });

  const [state, dispatch] = useReducer(
    tourReducer,
    INTERACTIVE_TOUR_STEPS.length,
    createInitialTourState
  );

  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const onNavigateRef = useRef(onNavigateStation);
  onNavigateRef.current = onNavigateStation;
  const lastNavRef = useRef<{
    planetId: TourPlanetId;
    moonId: string | null;
    initialized: boolean;
  }>({ planetId: null, moonId: null, initialized: false });

  const currentStep = state.active ? getTourStep(state.stepIndex) : null;
  const totalSteps = INTERACTIVE_TOUR_STEPS.length;
  const isFirst = state.stepIndex === 0;
  const isLast = state.stepIndex >= totalSteps - 1;

  // Mount portal slot observer + first-visit settle trigger (~800ms)
  useEffect(() => {
    setMounted(true);
    setViewport(readViewport());

    const syncSlot = () => {
      const el = document.getElementById("encorecut-hud-help-slot");
      setHelpSlot((prev) => (prev === el ? prev : el));
    };
    syncSlot();
    const mo = new MutationObserver(syncSlot);
    mo.observe(document.body, { childList: true, subtree: true });

    let startTimer: ReturnType<typeof setTimeout> | null = null;
    if (autoStart && !hasTourCompleted()) {
      startTimer = setTimeout(() => {
        lastNavRef.current = { planetId: null, moonId: null, initialized: false };
        dispatch({ type: "START", stepIndex: 0, totalSteps });
      }, FIRST_VISIT_SETTLE_MS);
    }

    return () => {
      mo.disconnect();
      if (startTimer) clearTimeout(startTimer);
    };
  }, [autoStart, totalSteps]);

  // Keep viewport measurements live while tour is active
  useEffect(() => {
    if (!state.active) return;
    const onResize = () => setViewport(readViewport());
    onResize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, [state.active]);

  // Measure actual tooltip box so auto-flip & clamping stay pixel-accurate
  useLayoutEffect(() => {
    if (!state.active) return;
    const el = tooltipRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setTooltipSize((prev) =>
          Math.abs(prev.width - rect.width) < 0.5 &&
          Math.abs(prev.height - rect.height) < 0.5
            ? prev
            : { width: rect.width, height: rect.height }
        );
      }
    };
    measure();

    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [state.active, state.stepIndex, viewport.width]);

  const finishTour = useCallback((mode: "complete" | "skip") => {
    markTourCompleted();
    dispatch({ type: mode === "complete" ? "COMPLETE" : "SKIP" });
    setTargetRect(null);
    lastNavRef.current = { planetId: null, moonId: null, initialized: false };
    onNavigateRef.current(null, null);
  }, []);

  const handleNext = useCallback(() => {
    if (isLast) {
      finishTour("complete");
      return;
    }
    dispatch({ type: "NEXT" });
  }, [finishTour, isLast]);

  const handlePrev = useCallback(() => {
    if (isFirst) return;
    dispatch({ type: "PREV" });
  }, [isFirst]);

  const replayTour = useCallback(() => {
    lastNavRef.current = { planetId: null, moonId: null, initialized: false };
    setTargetRect(null);
    dispatch({ type: "START", stepIndex: 0, totalSteps });
  }, [totalSteps]);

  // Capture-phase keyboard controls while guide is active
  useEffect(() => {
    if (!state.active) return;
    return attachTourKeyboardListeners({
      onNext: handleNext,
      onPrev: handlePrev,
      onClose: () => finishTour("skip"),
    });
  }, [state.active, handleNext, handlePrev, finishTour]);

  // Step navigation + async target wait + live bounding-rect observation
  useEffect(() => {
    if (!state.active || !currentStep) return;

    const controller = new AbortController();
    let stopObserving: (() => void) | null = null;
    let rafId: number | null = null;

    const desiredPlanet = currentStep.planetId;
    const desiredMoon = currentStep.moonId ?? null;
    const needsNav =
      !lastNavRef.current.initialized ||
      lastNavRef.current.planetId !== desiredPlanet ||
      lastNavRef.current.moonId !== desiredMoon;

    if (needsNav) {
      dispatch({ type: "SET_TRANSITIONING", value: true });
      lastNavRef.current = {
        planetId: desiredPlanet,
        moonId: desiredMoon,
        initialized: true,
      };
      onNavigateRef.current(desiredPlanet, desiredMoon);
    } else {
      const immediate = document.querySelector<HTMLElement>(
        resolveTourSelector(currentStep.target)
      );
      if (!immediate || !isRenderableRect(immediate.getBoundingClientRect())) {
        setTargetRect(null);
      }
    }

    void waitForTarget(currentStep.target, {
      timeoutMs: TARGET_WAIT_TIMEOUT_MS,
      signal: controller.signal,
    }).then((el) => {
      if (controller.signal.aborted) return;

      if (!el) {
        setTargetRect(null);
        dispatch({ type: "SET_TRANSITIONING", value: false });
        return;
      }

      // Ensure target inside scrollable drawers is visible before locking spotlight
      try {
        el.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: "instant" as ScrollBehavior,
        });
      } catch {
        // Ignore older browsers without "instant"
      }

      rafId = requestAnimationFrame(() => {
        if (controller.signal.aborted) return;
        stopObserving = observeTargetRect(
          el,
          (rect) => {
            setTargetRect(rect);
          },
          {
            onDisconnect: () => {
              if (!controller.signal.aborted) {
                setTargetRetryTick((n) => n + 1);
              }
            },
          }
        );
        dispatch({ type: "SET_TRANSITIONING", value: false });
      });
    });

    return () => {
      controller.abort();
      if (rafId !== null) cancelAnimationFrame(rafId);
      stopObserving?.();
    };
  }, [state.active, currentStep, targetRetryTick]);

  const spotlight = useMemo(() => {
    if (!targetRect || !currentStep) return null;
    const rect = computeSpotlightRect(
      targetRect,
      viewport,
      currentStep.padding,
      currentStep.borderRadius ?? 14
    );
    return rect.width > 0 && rect.height > 0 ? rect : null;
  }, [targetRect, viewport, currentStep]);

  const tooltipPosition = useMemo(() => {
    if (!currentStep) return null;
    const effectiveTooltip: TooltipSize = {
      width: Math.min(tooltipSize.width || 340, Math.max(220, viewport.width - 24)),
      height: tooltipSize.height || TOOLTIP_DEFAULT_HEIGHT,
    };
    if (!spotlight) {
      return {
        top: Math.max(12, Math.round((viewport.height - effectiveTooltip.height) / 2)),
        left: Math.max(12, Math.round((viewport.width - effectiveTooltip.width) / 2)),
        placement: currentStep.preferredPlacement,
        arrowSide: "bottom" as TourPlacement,
        arrowOffset: Math.round(effectiveTooltip.width / 2),
        fits: true,
        clamped: false,
        hasSpotlight: false,
      };
    }
    const pos = computeTooltipPosition(
      spotlight,
      effectiveTooltip,
      viewport,
      currentStep.preferredPlacement,
      {
        gap: 14,
        viewportMargin: 12,
        arrowInset: 22,
      }
    );
    return { ...pos, hasSpotlight: true };
  }, [currentStep, spotlight, tooltipSize, viewport]);

  const stepCounterLabel = `${String(state.stepIndex + 1).padStart(2, "0")} / ${String(
    totalSteps
  ).padStart(2, "0")}`;

  return (
    <>
      {/* '?' replay trigger portaled into the unified collision-proof bottom HUD shell */}
      {mounted &&
        helpSlot &&
        createPortal(
          <button
            type="button"
            onClick={replayTour}
            aria-label="Open interactive guide"
            title="Interactive Guide"
            data-onboarding-trigger="true"
            className={`pointer-events-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/12 bg-[#07070A]/75 font-mono-tech text-[11px] font-medium leading-none text-[#9CA3AF] backdrop-blur-md transition-colors duration-200 hover:border-white/25 hover:bg-white/[0.06] hover:text-[#F7F7F2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00E5FF] cursor-pointer sm:h-9 sm:w-9 ${
              state.active ? "pointer-events-none opacity-0" : "opacity-100"
            }`}
          >
            ?
          </button>,
          helpSlot
        )}

      {/* Live SVG Spotlight Mask + Directional Pointer Popover */}
      {mounted &&
        state.active &&
        currentStep &&
        tooltipPosition &&
        createPortal(
          <div
            data-tour-overlay="true"
            data-tour-step-id={currentStep.id}
            data-tour-step={state.stepIndex + 1}
            data-tour-transitioning={state.transitioning ? "true" : "false"}
            style={{ position: "fixed", inset: 0, zIndex: 9995 }}
            className="pointer-events-none select-none"
          >
            {/* Full-viewport SVG Spotlight Mask */}
            <svg
              aria-hidden="true"
              className="pointer-events-none fixed inset-0 h-full w-full"
              width={viewport.width}
              height={viewport.height}
              viewBox={`0 0 ${Math.max(1, viewport.width)} ${Math.max(1, viewport.height)}`}
              preserveAspectRatio="none"
            >
              <defs>
                <mask id={maskId}>
                  <rect width="100%" height="100%" fill="white" />
                  {spotlight && (
                    <rect
                      className="tour-spotlight-rect"
                      x={spotlight.x}
                      y={spotlight.y}
                      width={spotlight.width}
                      height={spotlight.height}
                      rx={spotlight.rx}
                      ry={spotlight.rx}
                      fill="black"
                      style={{ opacity: state.transitioning ? 0 : 1 }}
                    />
                  )}
                </mask>
              </defs>
              <rect
                width="100%"
                height="100%"
                fill="rgba(7, 7, 10, 0.72)"
                mask={`url(#${maskId})`}
              />
            </svg>

            {/* Click blocker around cutout (lets live target stay interactive when allowTargetClick is true) */}
            {currentStep.allowTargetClick && spotlight ? (
              <>
                <div
                  aria-hidden="true"
                  className="pointer-events-auto fixed inset-x-0 top-0"
                  style={{ height: `${Math.max(0, spotlight.y)}px` }}
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-auto fixed inset-x-0 bottom-0"
                  style={{
                    top: `${Math.max(0, spotlight.y + spotlight.height)}px`,
                  }}
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-auto fixed left-0"
                  style={{
                    top: `${Math.max(0, spotlight.y)}px`,
                    width: `${Math.max(0, spotlight.x)}px`,
                    height: `${Math.max(0, spotlight.height)}px`,
                  }}
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-auto fixed right-0"
                  style={{
                    top: `${Math.max(0, spotlight.y)}px`,
                    left: `${Math.max(0, spotlight.x + spotlight.width)}px`,
                    height: `${Math.max(0, spotlight.height)}px`,
                  }}
                />
              </>
            ) : (
              <div
                aria-hidden="true"
                className="pointer-events-auto fixed inset-0"
              />
            )}

            {/* Acid Volt Glowing Focus Ring framing the live element */}
            {spotlight && (
              <div
                aria-hidden="true"
                data-tour-spotlight-ring="true"
                className="tour-spotlight-ring pointer-events-none fixed top-0 left-0"
                style={{
                  transform: `translate3d(${spotlight.x}px, ${spotlight.y}px, 0)`,
                  width: `${spotlight.width}px`,
                  height: `${spotlight.height}px`,
                  borderRadius: `${spotlight.rx}px`,
                  border: "1.5px solid rgba(217, 255, 0, 0.88)",
                  boxShadow:
                    "0 0 0 1px rgba(217, 255, 0, 0.28), 0 0 24px rgba(217, 255, 0, 0.34), inset 0 0 12px rgba(217, 255, 0, 0.14)",
                  opacity: state.transitioning ? 0 : 1,
                }}
              />
            )}

            {/* Directional Obsidian Glass Tooltip Card */}
            <div
              ref={tooltipRef}
              role="dialog"
              aria-modal="false"
              aria-labelledby="tour-step-title"
              aria-describedby="tour-step-description"
              data-tour-popover="true"
              data-tour-placement={tooltipPosition.placement}
              className="tour-popover-card pointer-events-auto fixed top-0 left-0 w-[min(340px,calc(100vw-24px))] rounded-2xl border border-white/15 bg-[#0B0B10]/95 text-[#F7F7F2] shadow-[0_24px_64px_rgba(0,0,0,0.9)] backdrop-blur-md"
              style={{
                transform: `translate3d(${tooltipPosition.left}px, ${tooltipPosition.top}px, 0)`,
                opacity: state.transitioning ? 0 : 1,
              }}
            >
              {/* Directional Pointer Arrow aiming straight at target center */}
              {tooltipPosition.hasSpotlight && (
                <span
                  aria-hidden="true"
                  data-tour-arrow={tooltipPosition.arrowSide}
                  className={`pointer-events-none absolute h-3 w-3 rotate-45 border-white/15 bg-[#0B0B10] ${getArrowBorderClass(
                    tooltipPosition.arrowSide
                  )}`}
                  style={getArrowStyle(
                    tooltipPosition.arrowSide,
                    tooltipPosition.arrowOffset
                  )}
                />
              )}

              {/* Header: Monospace Step Counter + Tag + Skip */}
              <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: currentStep.accent,
                      boxShadow: `0 0 8px ${currentStep.accent}`,
                    }}
                  />
                  <span className="shrink-0 text-[#D9FF00]">
                    {stepCounterLabel}
                  </span>
                  <span className="text-white/25">·</span>
                  <span className="truncate text-[#9CA3AF]">
                    {currentStep.tag}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => finishTour("skip")}
                  data-tour-skip="true"
                  className="inline-flex shrink-0 items-center gap-1 font-mono-tech text-[10px] font-medium tracking-[0.14em] uppercase text-[#9CA3AF] transition-colors hover:text-[#F7F7F2] cursor-pointer"
                >
                  <span>Skip</span>
                  <kbd className="hidden rounded border border-white/15 bg-white/[0.05] px-1 py-0.5 text-[8px] leading-none text-[#9CA3AF] sm:inline">
                    ESC
                  </kbd>
                </button>
              </div>

              {/* Body: Tight Space Grotesk Headline + Plain-English Description */}
              <div className="space-y-1.5 px-4 py-3.5">
                <h2
                  id="tour-step-title"
                  className="text-[15px] font-bold leading-snug tracking-tight text-[#F7F7F2]"
                >
                  {currentStep.title}
                </h2>
                <p
                  id="tour-step-description"
                  className="text-[13px] leading-relaxed text-[#D1D5DB]"
                >
                  {currentStep.description}
                </p>
              </div>

              {/* Footer: Step Dots + Back / Next */}
              <div className="flex items-center justify-between gap-2 border-t border-white/10 px-4 py-2.5">
                <div
                  className="flex items-center gap-1"
                  aria-label="Guide progress"
                >
                  {INTERACTIVE_TOUR_STEPS.map((step, idx) => {
                    const active = idx === state.stepIndex;
                    const done = idx < state.stepIndex;
                    return (
                      <button
                        key={step.id}
                        type="button"
                        aria-label={`Go to step ${idx + 1}: ${step.title}`}
                        onClick={() =>
                          dispatch({ type: "GO_TO", stepIndex: idx })
                        }
                        className={`h-1.5 rounded-full transition-all cursor-pointer ${
                          active
                            ? "w-4 bg-[#D9FF00] shadow-[0_0_8px_rgba(217,255,0,0.6)]"
                            : done
                              ? "w-1.5 bg-[#D9FF00]/50 hover:bg-[#D9FF00]/80"
                              : "w-1.5 bg-white/20 hover:bg-white/40"
                        }`}
                      />
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  {!isFirst && (
                    <button
                      type="button"
                      onClick={handlePrev}
                      data-tour-prev="true"
                      className="inline-flex h-8 items-center gap-1 rounded-full border border-white/15 bg-white/[0.04] px-3 font-mono-tech text-[10px] font-semibold tracking-wider uppercase text-[#F7F7F2] transition-colors hover:border-white/30 hover:bg-white/[0.08] cursor-pointer"
                    >
                      <ArrowLeft className="h-3 w-3" />
                      <span>Back</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleNext}
                    data-tour-next="true"
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-[#D9FF00] px-3.5 font-mono-tech text-[10px] font-bold tracking-wider uppercase text-[#07070A] shadow-[0_0_18px_rgba(217,255,0,0.3)] transition-colors hover:bg-[#E4FF4D] cursor-pointer"
                  >
                    <span>{isLast ? "Done" : "Next"}</span>
                    {isLast ? (
                      <Check className="h-3 w-3 stroke-[2.6]" />
                    ) : (
                      <ArrowRight className="h-3 w-3" />
                    )}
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
