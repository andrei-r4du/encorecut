/**
 * EncoreCut interactive spotlight tour — pure geometry, state machine and
 * resilient DOM helpers. No React imports; safe to import during SSR (all DOM
 * globals are accessed lazily and guarded).
 */

import { getTotalTourSteps, type TourPlacement } from "./tour-steps";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface TooltipSize {
  width: number;
  height: number;
}

export interface SpotlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Corner radius, already clamped to fit the rect. */
  rx: number;
}

export interface TooltipPositionOptions {
  /** Minimum distance between tooltip and viewport edge (default 12). */
  viewportMargin?: number;
  /** Distance between spotlight edge and tooltip (default 14). */
  gap?: number;
  /** Minimum distance between arrow and tooltip corners (default 20). */
  arrowInset?: number;
}

export interface TooltipPositionResult {
  top: number;
  left: number;
  placement: TourPlacement;
  /** Tooltip edge the arrow sits on (opposite of `placement`). */
  arrowSide: TourPlacement;
  /** Px along the arrow edge (from its top/left corner) pointing at the spotlight center. */
  arrowOffset: number;
  /** Whether the chosen placement had enough room without overlapping the spotlight. */
  fits: boolean;
  /** Whether the raw position had to be clamped to stay inside the viewport. */
  clamped: boolean;
}

export type TourStatus = "idle" | "active" | "completed" | "skipped";

export interface TourState {
  active: boolean;
  stepIndex: number;
  totalSteps: number;
  transitioning: boolean;
  status: TourStatus;
}

export type TourAction =
  | { type: "START"; stepIndex?: number; totalSteps?: number }
  | { type: "NEXT" }
  | { type: "PREV" }
  | { type: "GO_TO"; stepIndex: number }
  | { type: "COMPLETE" }
  | { type: "SKIP" }
  | { type: "CLOSE" }
  | { type: "SET_TRANSITIONING"; value: boolean };

// ---------------------------------------------------------------------------
// Selectors & rect helpers
// ---------------------------------------------------------------------------

export function resolveTourSelector(targetOrSelector: string): string {
  const raw = targetOrSelector.trim();
  if (raw.startsWith("[") || raw.startsWith(".") || raw.startsWith("#")) return raw;
  const escaped = raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `[data-tour="${escaped}"]`;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export function isRenderableRect(rect: RectLike): boolean {
  if (!rect) return false;
  return (
    finite(rect.top) &&
    finite(rect.left) &&
    finite(rect.width) &&
    finite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max));

export function computeSpotlightRect(
  targetRect: RectLike,
  viewport: ViewportSize,
  padding = 8,
  borderRadius = 12
): SpotlightRect {
  const vw = finite(viewport?.width) ? Math.max(0, viewport.width) : 0;
  const vh = finite(viewport?.height) ? Math.max(0, viewport.height) : 0;
  const pad = finite(padding) ? Math.max(0, padding) : 0;

  if (!targetRect || !isRenderableRect(targetRect)) {
    return { x: 0, y: 0, width: 0, height: 0, rx: 0 };
  }

  const left = clamp(targetRect.left - pad, 0, vw);
  const top = clamp(targetRect.top - pad, 0, vh);
  const right = clamp(targetRect.left + targetRect.width + pad, 0, vw);
  const bottom = clamp(targetRect.top + targetRect.height + pad, 0, vh);

  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  const radius = finite(borderRadius) ? Math.max(0, borderRadius) : 0;
  const rx = Math.max(0, Math.min(radius, width / 2, height / 2));

  return { x: left, y: top, width, height, rx };
}

// ---------------------------------------------------------------------------
// Tooltip positioning
// ---------------------------------------------------------------------------

const OPPOSITE: Record<TourPlacement, TourPlacement> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

const isVertical = (p: TourPlacement) => p === "top" || p === "bottom";

export function computeTooltipPosition(
  spotlight: SpotlightRect,
  tooltip: TooltipSize,
  viewport: ViewportSize,
  preferredPlacement: TourPlacement,
  options: TooltipPositionOptions = {}
): TooltipPositionResult {
  const margin = options.viewportMargin ?? 12;
  const gap = options.gap ?? 14;
  const arrowInset = options.arrowInset ?? 20;

  const vw = Math.max(0, viewport.width);
  const vh = Math.max(0, viewport.height);
  const tw = Math.max(0, tooltip.width);
  const th = Math.max(0, tooltip.height);

  const centerX = spotlight.x + spotlight.width / 2;
  const centerY = spotlight.y + spotlight.height / 2;

  const space: Record<TourPlacement, number> = {
    top: spotlight.y - gap - margin,
    bottom: vh - (spotlight.y + spotlight.height) - gap - margin,
    left: spotlight.x - gap - margin,
    right: vw - (spotlight.x + spotlight.width) - gap - margin,
  };
  const needed = (p: TourPlacement) => (isVertical(p) ? th : tw);
  const fitsSide = (p: TourPlacement) => space[p] >= needed(p);

  const opposite = OPPOSITE[preferredPlacement];
  const perpendicular: TourPlacement[] = isVertical(preferredPlacement)
    ? ["left", "right"]
    : ["top", "bottom"];
  perpendicular.sort((a, b) => space[b] - space[a]);

  const narrow = vw < 640;
  const order: TourPlacement[] =
    narrow && !isVertical(preferredPlacement)
      ? // Mobile: a left/right tooltip that doesn't fit drops to top/bottom.
        [preferredPlacement, ...perpendicular, opposite]
      : [preferredPlacement, opposite, ...perpendicular];

  let placement = order.find(fitsSide);
  const fits = placement !== undefined;
  if (!placement) {
    if (narrow) {
      placement = space.top >= space.bottom ? "top" : "bottom";
    } else {
      // Pick the side with the least overflow.
      placement = order.reduce((best, p) =>
        space[p] - needed(p) > space[best] - needed(best) ? p : best
      );
    }
  }

  let rawTop: number;
  let rawLeft: number;
  switch (placement) {
    case "top":
      rawTop = spotlight.y - gap - th;
      rawLeft = centerX - tw / 2;
      break;
    case "bottom":
      rawTop = spotlight.y + spotlight.height + gap;
      rawLeft = centerX - tw / 2;
      break;
    case "left":
      rawTop = centerY - th / 2;
      rawLeft = spotlight.x - gap - tw;
      break;
    case "right":
    default:
      rawTop = centerY - th / 2;
      rawLeft = spotlight.x + spotlight.width + gap;
      break;
  }

  const top = clamp(rawTop, margin, vh - th - margin);
  const left = clamp(rawLeft, margin, vw - tw - margin);
  const clamped = top !== rawTop || left !== rawLeft;

  const edgeSize = isVertical(placement) ? tw : th;
  const aim = isVertical(placement) ? centerX - left : centerY - top;
  const arrowOffset =
    edgeSize >= arrowInset * 2 ? clamp(aim, arrowInset, edgeSize - arrowInset) : edgeSize / 2;

  return {
    top,
    left,
    placement,
    arrowSide: OPPOSITE[placement],
    arrowOffset,
    fits,
    clamped,
  };
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

export function createInitialTourState(totalSteps: number = getTotalTourSteps()): TourState {
  return {
    active: false,
    stepIndex: 0,
    totalSteps: Math.max(0, Math.floor(totalSteps)),
    transitioning: false,
    status: "idle",
  };
}

const clampIndex = (index: number, total: number) =>
  total <= 0 ? 0 : clamp(Math.floor(Number.isFinite(index) ? index : 0), 0, total - 1);

export function tourReducer(state: TourState, action: TourAction): TourState {
  switch (action.type) {
    case "START": {
      const totalSteps =
        action.totalSteps !== undefined ? Math.max(0, Math.floor(action.totalSteps)) : state.totalSteps;
      if (totalSteps <= 0) {
        return { ...state, totalSteps, active: false, transitioning: false, status: "completed" };
      }
      return {
        active: true,
        stepIndex: clampIndex(action.stepIndex ?? 0, totalSteps),
        totalSteps,
        transitioning: false,
        status: "active",
      };
    }
    case "NEXT": {
      if (!state.active) return state;
      if (state.stepIndex >= state.totalSteps - 1) {
        return { ...state, active: false, transitioning: false, status: "completed" };
      }
      return { ...state, stepIndex: state.stepIndex + 1 };
    }
    case "PREV": {
      if (!state.active || state.stepIndex <= 0) return state;
      return { ...state, stepIndex: state.stepIndex - 1 };
    }
    case "GO_TO": {
      if (!state.active) return state;
      const stepIndex = clampIndex(action.stepIndex, state.totalSteps);
      return stepIndex === state.stepIndex ? state : { ...state, stepIndex };
    }
    case "COMPLETE":
      return { ...state, active: false, transitioning: false, status: "completed" };
    case "SKIP":
      if (!state.active) return state;
      return { ...state, active: false, transitioning: false, status: "skipped" };
    case "CLOSE":
      // Dismiss without a verdict; stepIndex is kept so the tour can resume.
      if (!state.active) return state;
      return { ...state, active: false, transitioning: false, status: "idle" };
    case "SET_TRANSITIONING":
      return state.transitioning === action.value ? state : { ...state, transitioning: action.value };
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function readyElement(el: Element | null): HTMLElement | null {
  if (!el || typeof (el as HTMLElement).getBoundingClientRect !== "function") return null;
  try {
    return isRenderableRect((el as HTMLElement).getBoundingClientRect()) ? (el as HTMLElement) : null;
  } catch {
    return null;
  }
}

export interface WaitForTargetOptions {
  timeoutMs?: number;
  pollMs?: number;
  root?: ParentNode;
  signal?: AbortSignal;
}

export function waitForTarget(
  targetOrSelector: string,
  options: WaitForTargetOptions = {}
): Promise<HTMLElement | null> {
  const { timeoutMs = 2500, pollMs = 100, signal } = options;
  const root: ParentNode | null =
    options.root ?? (typeof document !== "undefined" ? document : null);
  if (!root || signal?.aborted) return Promise.resolve(null);

  const selector = resolveTourSelector(targetOrSelector);

  const query = (): HTMLElement | null => readyElement(root.querySelector(selector));

  let initial: HTMLElement | null;
  try {
    initial = query();
  } catch {
    // Invalid selector — nothing will ever match.
    return Promise.resolve(null);
  }
  if (initial) return Promise.resolve(initial);

  return new Promise<HTMLElement | null>((resolve) => {
    let settled = false;
    let observer: MutationObserver | null = null;
    let pollId: ReturnType<typeof setInterval> | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const onAbort = () => finish(null);

    function finish(value: HTMLElement | null) {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      if (pollId !== null) clearInterval(pollId);
      if (timeoutId !== null) clearTimeout(timeoutId);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    }

    const check = () => {
      if (settled) return;
      try {
        const el = query();
        if (el) finish(el);
      } catch {
        finish(null);
      }
    };

    if (typeof MutationObserver !== "undefined") {
      try {
        observer = new MutationObserver(check);
        observer.observe(root as unknown as Node, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      } catch {
        observer = null;
      }
    }

    pollId = setInterval(check, Math.max(16, pollMs));
    timeoutId = setTimeout(() => finish(null), Math.max(0, timeoutMs));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function toRectLike(rect: RectLike): RectLike {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

const sameRect = (a: RectLike | null, b: RectLike) =>
  !!a && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;

export interface ObserveTargetRectOptions {
  /** Called once if the observed element is removed from the DOM (`isConnected === false`). */
  onDisconnect?: () => void;
}

export function observeTargetRect(
  element: HTMLElement,
  onRect: (rect: RectLike) => void,
  options: ObserveTargetRectOptions = {}
): () => void {
  let disposed = false;
  let disconnectedNotified = false;
  let last: RectLike | null = null;
  let frame: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const hasRaf = typeof requestAnimationFrame === "function";

  const measure = () => {
    frame = null;
    timer = null;
    if (disposed) return;
    if ("isConnected" in element && element.isConnected === false) {
      if (!disconnectedNotified) {
        disconnectedNotified = true;
        options.onDisconnect?.();
      }
      return;
    }
    let rect: RectLike;
    try {
      rect = toRectLike(element.getBoundingClientRect());
    } catch {
      return;
    }
    if (sameRect(last, rect)) return;
    last = rect;
    onRect(rect);
  };

  const schedule = () => {
    if (disposed || frame !== null || timer !== null) return;
    if (hasRaf) frame = requestAnimationFrame(measure);
    else timer = setTimeout(measure, 16);
  };

  measure();

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    try {
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(element);
    } catch {
      resizeObserver = null;
    }
  }

  let mutationObserver: MutationObserver | null = null;
  const body = typeof document !== "undefined" ? document.body : null;
  if (body && typeof MutationObserver !== "undefined") {
    try {
      mutationObserver = new MutationObserver(schedule);
      mutationObserver.observe(body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    } catch {
      mutationObserver = null;
    }
  }

  const win = typeof window !== "undefined" ? window : null;
  win?.addEventListener("resize", schedule);
  win?.addEventListener("scroll", schedule, true);

  return () => {
    if (disposed) return;
    disposed = true;
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    win?.removeEventListener("resize", schedule);
    win?.removeEventListener("scroll", schedule, true);
    if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    if (timer !== null) clearTimeout(timer);
    frame = null;
    timer = null;
  };
}

const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as Partial<HTMLElement>;
  if (typeof el.tagName === "string" && TYPING_TAGS.has(el.tagName.toUpperCase())) return true;
  return el.isContentEditable === true;
}

function isNonNextPopoverButton(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as Partial<HTMLElement>;
  if (typeof el.tagName !== "string" || el.tagName.toUpperCase() !== "BUTTON") return false;
  if (typeof el.closest !== "function") return false;
  if (!el.closest('[data-tour-popover="true"]')) return false;
  return typeof el.getAttribute === "function"
    ? el.getAttribute("data-tour-next") !== "true"
    : false;
}

export interface TourKeyboardHandlers {
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export function attachTourKeyboardListeners(handlers: TourKeyboardHandlers): () => void {
  const win = typeof window !== "undefined" ? window : null;
  if (!win) return () => {};

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handlers.onClose();
      return;
    }

    const isNext = event.key === "ArrowRight" || event.key === "Enter";
    const isPrev = event.key === "ArrowLeft";
    if (!isNext && !isPrev) return;
    if (event.repeat) return;

    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (isTypingTarget(event.target) || isTypingTarget(active)) return;

    // Allow Enter to activate focused Skip/Back/step-dot buttons natively instead of advancing.
    if (
      event.key === "Enter" &&
      (isNonNextPopoverButton(event.target) || isNonNextPopoverButton(active))
    ) {
      return;
    }

    // preventDefault also stops Enter from "clicking" a focused Next button (double advance).
    event.preventDefault();
    event.stopPropagation();
    if (isNext) handlers.onNext();
    else handlers.onPrev();
  };

  win.addEventListener("keydown", onKeyDown as EventListener, true);
  return () => win.removeEventListener("keydown", onKeyDown as EventListener, true);
}
