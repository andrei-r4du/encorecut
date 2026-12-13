import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  type SpotlightRect,
  type TourState,
  type ViewportSize,
} from "@/lib/tour/tour-engine";
import {
  INTERACTIVE_TOUR_STEPS,
  TOUR_STORAGE_KEY,
  getTotalTourSteps,
  getTourStep,
  hasTourCompleted,
  markTourCompleted,
  resetTourCompletion,
  type TourPlacement,
} from "@/lib/tour/tour-steps";

const MARGIN = 12;
const ARROW_INSET = 20;
const MOBILE: ViewportSize = { width: 390, height: 844 };
const DESKTOP: ViewportSize = { width: 1440, height: 900 };

function spot(x: number, y: number, width: number, height: number): SpotlightRect {
  return { x, y, width, height, rx: 0 };
}

function expectInsideViewport(
  result: { top: number; left: number },
  tooltip: { width: number; height: number },
  viewport: ViewportSize
) {
  expect(result.left).toBeGreaterThanOrEqual(MARGIN);
  expect(result.top).toBeGreaterThanOrEqual(MARGIN);
  expect(result.left + tooltip.width).toBeLessThanOrEqual(viewport.width - MARGIN);
  expect(result.top + tooltip.height).toBeLessThanOrEqual(viewport.height - MARGIN);
}

// ---------------------------------------------------------------------------
// Step catalogue
// ---------------------------------------------------------------------------

describe("tour steps catalogue", () => {
  it("exposes the 8 locked steps in order", () => {
    expect(getTotalTourSteps()).toBe(8);
    expect(INTERACTIVE_TOUR_STEPS.map((s) => s.id)).toEqual([
      "planet-dock",
      "live-concerts",
      "capture-studio",
      "cinema-ab",
      "pulse-feed",
      "war-room",
      "hud-map",
      "hud-quality-qr",
    ]);
    expect(INTERACTIVE_TOUR_STEPS.map((s) => s.planetId)).toEqual([
      null,
      null,
      "capture",
      "cinema",
      "feed",
      "war-room",
      null,
      null,
    ]);
    expect(getTourStep(3)?.allowTargetClick).toBe(true);
    expect(getTourStep(3)?.moonId).toBe("watch-ab");
  });

  it("uses palette accents, 6–8px padding and no third-party branding", () => {
    const palette = new Set(["#D9FF00", "#00E5FF", "#FF2A85", "#FF4D1C"]);
    for (const step of INTERACTIVE_TOUR_STEPS) {
      expect(step.target).toBe(step.id);
      expect(palette.has(step.accent)).toBe(true);
      expect(step.padding).toBeGreaterThanOrEqual(6);
      expect(step.padding).toBeLessThanOrEqual(8);
      expect(step.tag).toBe(step.tag.toUpperCase());
      const copy = `${step.tag} ${step.title} ${step.description}`.toLowerCase();
      expect(copy).not.toContain("beach, please");
      expect(copy).not.toContain("nibiru");
    }
  });

  it("getTourStep returns null out of range", () => {
    expect(getTourStep(0)?.id).toBe("planet-dock");
    expect(getTourStep(7)?.id).toBe("hud-quality-qr");
    expect(getTourStep(-1)).toBeNull();
    expect(getTourStep(8)).toBeNull();
    expect(getTourStep(1.5)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("tour completion storage", () => {
  it("marks, reads and resets completion", () => {
    const storage = memoryStorage();
    expect(hasTourCompleted(storage)).toBe(false);
    markTourCompleted(storage);
    expect(storage.map.get(TOUR_STORAGE_KEY)).toBe("1");
    expect(hasTourCompleted(storage)).toBe(true);
    resetTourCompletion(storage);
    expect(hasTourCompleted(storage)).toBe(false);
  });

  it("uses the v2 storage key", () => {
    expect(TOUR_STORAGE_KEY).toBe("encorecut_interactive_guide_v2_done");
  });

  it("treats null / missing storage as not completed and never throws", () => {
    expect(hasTourCompleted(null)).toBe(false);
    expect(() => markTourCompleted(null)).not.toThrow();
    expect(() => resetTourCompletion(null)).not.toThrow();
    // Simulate SSR / no Web Storage (newer Node versions may expose a partial global).
    vi.stubGlobal("localStorage", undefined);
    try {
      expect(hasTourCompleted()).toBe(false);
      expect(() => markTourCompleted()).not.toThrow();
      expect(hasTourCompleted()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("swallows throwing storage", () => {
    const boom = () => {
      throw new Error("SecurityError");
    };
    expect(hasTourCompleted({ getItem: boom })).toBe(false);
    expect(() => markTourCompleted({ setItem: boom })).not.toThrow();
    expect(() => resetTourCompletion({ removeItem: boom })).not.toThrow();
  });

  it("falls back to globalThis.localStorage when no storage is passed", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      markTourCompleted();
      expect(hasTourCompleted()).toBe(true);
      resetTourCompletion();
      expect(hasTourCompleted()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ---------------------------------------------------------------------------
// Selectors & spotlight
// ---------------------------------------------------------------------------

describe("resolveTourSelector / isRenderableRect", () => {
  it("wraps bare targets and passes through selectors", () => {
    expect(resolveTourSelector("planet-dock")).toBe('[data-tour="planet-dock"]');
    expect(resolveTourSelector('[data-tour="x"]')).toBe('[data-tour="x"]');
    expect(resolveTourSelector(".pill")).toBe(".pill");
    expect(resolveTourSelector("#map")).toBe("#map");
  });

  it("rejects zero, negative and non-finite rects", () => {
    expect(isRenderableRect({ top: 0, left: 0, width: 10, height: 10 })).toBe(true);
    expect(isRenderableRect({ top: 0, left: 0, width: 0, height: 10 })).toBe(false);
    expect(isRenderableRect({ top: 0, left: 0, width: 10, height: -1 })).toBe(false);
    expect(isRenderableRect({ top: NaN, left: 0, width: 10, height: 10 })).toBe(false);
    expect(isRenderableRect({ top: 0, left: 0, width: Infinity, height: 10 })).toBe(false);
  });
});

describe("computeSpotlightRect", () => {
  it("applies padding around the target", () => {
    const r = computeSpotlightRect({ top: 100, left: 200, width: 120, height: 40 }, DESKTOP, 8, 999);
    expect(r).toEqual({ x: 192, y: 92, width: 136, height: 56, rx: 28 });
  });

  it("clamps the padded rect inside the viewport", () => {
    const r = computeSpotlightRect({ top: -20, left: -30, width: 100, height: 60 }, MOBILE, 8, 12);
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
    expect(r.width).toBe(78); // -30 + 100 + 8
    expect(r.height).toBe(48); // -20 + 60 + 8

    const br = computeSpotlightRect({ top: 820, left: 350, width: 100, height: 100 }, MOBILE, 8, 12);
    expect(br.x + br.width).toBe(390);
    expect(br.y + br.height).toBe(844);
  });

  it("clamps rx to half of the smaller side and never negative", () => {
    expect(computeSpotlightRect({ top: 10, left: 10, width: 200, height: 20 }, DESKTOP, 6, 999).rx).toBe(16);
    expect(computeSpotlightRect({ top: 10, left: 10, width: 200, height: 200 }, DESKTOP, 6, 14).rx).toBe(14);
    expect(computeSpotlightRect({ top: 10, left: 10, width: 200, height: 200 }, DESKTOP, 6, -5).rx).toBe(0);
  });

  it("handles zero-size, off-screen and negative-padding edge cases cleanly", () => {
    expect(computeSpotlightRect({ top: 10, left: 10, width: 0, height: 0 }, DESKTOP)).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      rx: 0,
    });
    const off = computeSpotlightRect({ top: 2000, left: 2000, width: 50, height: 50 }, DESKTOP, 8, 12);
    expect(off.width).toBe(0);
    expect(off.height).toBe(0);
    expect(off.rx).toBe(0);
    const neg = computeSpotlightRect({ top: 10, left: 10, width: 50, height: 50 }, DESKTOP, -10, 0);
    expect(neg).toEqual({ x: 10, y: 10, width: 50, height: 50, rx: 0 });
  });
});

// ---------------------------------------------------------------------------
// Tooltip positioning
// ---------------------------------------------------------------------------

describe("computeTooltipPosition — placement & auto-flip", () => {
  const tip = { width: 300, height: 160 };
  const center = spot(620, 400, 200, 100);

  it.each<TourPlacement>(["top", "bottom", "left", "right"])(
    "honours preferred %s placement when it fits",
    (placement) => {
      const r = computeTooltipPosition(center, tip, DESKTOP, placement);
      expect(r.placement).toBe(placement);
      expect(r.fits).toBe(true);
      expectInsideViewport(r, tip, DESKTOP);
      const expectedArrow = { top: "bottom", bottom: "top", left: "right", right: "left" }[placement];
      expect(r.arrowSide).toBe(expectedArrow);
      if (placement === "top") expect(r.top + tip.height).toBe(center.y - 14);
      if (placement === "bottom") expect(r.top).toBe(center.y + center.height + 14);
      if (placement === "left") expect(r.left + tip.width).toBe(center.x - 14);
      if (placement === "right") expect(r.left).toBe(center.x + center.width + 14);
    }
  );

  it("flips top -> bottom when the target hugs the top edge", () => {
    const r = computeTooltipPosition(spot(600, 10, 200, 40), tip, DESKTOP, "top");
    expect(r.placement).toBe("bottom");
    expect(r.arrowSide).toBe("top");
  });

  it("flips bottom -> top when the target hugs the bottom edge (bottom dock)", () => {
    const r = computeTooltipPosition(spot(500, 820, 440, 64), tip, DESKTOP, "bottom");
    expect(r.placement).toBe("top");
    expect(r.arrowSide).toBe("bottom");
    expectInsideViewport(r, tip, DESKTOP);
  });

  it("flips left -> right when the target hugs the left edge", () => {
    const r = computeTooltipPosition(spot(10, 300, 120, 200), tip, DESKTOP, "left");
    expect(r.placement).toBe("right");
    expect(r.arrowSide).toBe("left");
  });

  it("flips right -> left when the target hugs the right edge", () => {
    const r = computeTooltipPosition(spot(1300, 300, 130, 200), tip, DESKTOP, "right");
    expect(r.placement).toBe("left");
    expect(r.arrowSide).toBe("right");
  });

  it("falls to a perpendicular side when both preferred and opposite are blocked", () => {
    // Full-height panel in the middle: no room above or below.
    const r = computeTooltipPosition(spot(500, 0, 300, 900), tip, DESKTOP, "top");
    expect(["left", "right"]).toContain(r.placement);
    // Perpendicular sides are tried roomiest-first: right (614px) beats left (474px).
    expect(r.placement).toBe("right");
  });

  it("on narrow mobile viewports, left/right falls back to the roomier vertical side", () => {
    const mobileTip = { width: 340, height: 180 };
    // Panel docked low on screen: more room above.
    const low = computeTooltipPosition(spot(20, 500, 350, 200), mobileTip, MOBILE, "left");
    expect(low.placement).toBe("top");
    expectInsideViewport(low, mobileTip, MOBILE);
    // Panel high on screen: more room below.
    const high = computeTooltipPosition(spot(20, 120, 350, 200), mobileTip, MOBILE, "right");
    expect(high.placement).toBe("bottom");
    expectInsideViewport(high, mobileTip, MOBILE);
  });

  it("on mobile, when nothing fits, still picks a vertical side and stays inside the viewport", () => {
    const mobileTip = { width: 340, height: 300 };
    const r = computeTooltipPosition(spot(0, 200, 390, 500), mobileTip, MOBILE, "left");
    expect(r.fits).toBe(false);
    expect(["top", "bottom"]).toContain(r.placement);
    expect(r.clamped).toBe(true);
    expectInsideViewport(r, mobileTip, MOBILE);
  });
});

describe("computeTooltipPosition — viewport clamping & arrow aim", () => {
  const viewports: Array<[string, ViewportSize]> = [
    ["mobile 390x844", MOBILE],
    ["desktop 1440x900", DESKTOP],
  ];
  const placements: TourPlacement[] = ["top", "bottom", "left", "right"];

  for (const [label, vp] of viewports) {
    const tip = { width: Math.min(320, vp.width - 2 * MARGIN), height: 170 };
    const targets: RectLike[] = [
      { left: 0, top: 0, width: 40, height: 40 }, // top-left corner
      { left: vp.width - 40, top: 0, width: 40, height: 40 }, // top-right corner
      { left: 0, top: vp.height - 60, width: vp.width, height: 60 }, // bottom dock
      { left: vp.width - 50, top: vp.height - 50, width: 50, height: 50 }, // bottom-right corner
      { left: vp.width / 2 - 30, top: vp.height / 2 - 20, width: 60, height: 40 }, // center
      { left: 4, top: vp.height / 2 - 100, width: 80, height: 200 }, // left rail
    ];

    for (const target of targets) {
      for (const placement of placements) {
        it(`${label}: target @${target.left},${target.top} prefers ${placement}`, () => {
          const s = computeSpotlightRect(target, vp, 8, 999);
          const r = computeTooltipPosition(s, tip, vp, placement);
          expectInsideViewport(r, tip, vp);

          const edge = r.placement === "top" || r.placement === "bottom" ? tip.width : tip.height;
          expect(r.arrowOffset).toBeGreaterThanOrEqual(ARROW_INSET);
          expect(r.arrowOffset).toBeLessThanOrEqual(edge - ARROW_INSET);

          // Arrow aims at the spotlight centre (or the nearest point allowed by the inset).
          const aim =
            r.placement === "top" || r.placement === "bottom"
              ? s.x + s.width / 2 - r.left
              : s.y + s.height / 2 - r.top;
          const expected = Math.min(Math.max(aim, ARROW_INSET), edge - ARROW_INSET);
          expect(r.arrowOffset).toBeCloseTo(expected, 6);
        });
      }
    }
  }

  it("arrow points exactly at target centre when unclamped", () => {
    const tip = { width: 300, height: 160 };
    const s = spot(620, 400, 200, 100);
    const r = computeTooltipPosition(s, tip, DESKTOP, "bottom");
    expect(r.clamped).toBe(false);
    expect(r.left + r.arrowOffset).toBe(s.x + s.width / 2);
  });

  it("reports clamped=true when shifted horizontally to stay on-screen", () => {
    const tip = { width: 300, height: 160 };
    const r = computeTooltipPosition(spot(0, 400, 40, 40), tip, DESKTOP, "bottom");
    expect(r.placement).toBe("bottom");
    expect(r.left).toBe(MARGIN);
    expect(r.clamped).toBe(true);
    expect(r.arrowOffset).toBe(ARROW_INSET);
  });

  it("respects custom margin / gap / arrowInset options", () => {
    const tip = { width: 200, height: 100 };
    const r = computeTooltipPosition(spot(600, 400, 100, 50), tip, DESKTOP, "top", {
      viewportMargin: 24,
      gap: 30,
      arrowInset: 40,
    });
    expect(r.top + tip.height).toBe(400 - 30);
    expect(r.arrowOffset).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

describe("tourReducer", () => {
  const total = getTotalTourSteps();
  let state: TourState;

  beforeEach(() => {
    state = createInitialTourState();
  });

  it("starts idle with the catalogue length", () => {
    expect(state).toEqual({
      active: false,
      stepIndex: 0,
      totalSteps: 8,
      transitioning: false,
      status: "idle",
    });
  });

  it("START activates at step 0 (or a clamped requested step)", () => {
    expect(tourReducer(state, { type: "START" })).toMatchObject({ active: true, stepIndex: 0, status: "active" });
    expect(tourReducer(state, { type: "START", stepIndex: 99 }).stepIndex).toBe(total - 1);
    expect(tourReducer(state, { type: "START", totalSteps: 3, stepIndex: 2 })).toMatchObject({
      totalSteps: 3,
      stepIndex: 2,
    });
    expect(tourReducer(state, { type: "START", totalSteps: 0 })).toMatchObject({
      active: false,
      status: "completed",
    });
  });

  it("NEXT walks all 8 steps and completes after the last", () => {
    let s = tourReducer(state, { type: "START" });
    const visited = [s.stepIndex];
    for (let i = 1; i < total; i++) {
      s = tourReducer(s, { type: "NEXT" });
      visited.push(s.stepIndex);
      expect(s.active).toBe(true);
    }
    expect(visited).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    s = tourReducer(s, { type: "NEXT" });
    expect(s).toMatchObject({ active: false, status: "completed", stepIndex: 7 });
    // Further NEXT is a no-op once inactive.
    expect(tourReducer(s, { type: "NEXT" })).toBe(s);
  });

  it("PREV clamps at 0", () => {
    let s = tourReducer(state, { type: "START", stepIndex: 1 });
    s = tourReducer(s, { type: "PREV" });
    expect(s.stepIndex).toBe(0);
    const again = tourReducer(s, { type: "PREV" });
    expect(again).toBe(s);
    expect(again.stepIndex).toBe(0);
  });

  it("GO_TO jumps and clamps", () => {
    let s = tourReducer(state, { type: "START" });
    s = tourReducer(s, { type: "GO_TO", stepIndex: 5 });
    expect(s.stepIndex).toBe(5);
    expect(tourReducer(s, { type: "GO_TO", stepIndex: -3 }).stepIndex).toBe(0);
    expect(tourReducer(s, { type: "GO_TO", stepIndex: 42 }).stepIndex).toBe(7);
    expect(tourReducer(s, { type: "GO_TO", stepIndex: 5 })).toBe(s);
    // Ignored while inactive.
    expect(tourReducer(state, { type: "GO_TO", stepIndex: 3 })).toBe(state);
  });

  it("SKIP, CLOSE and COMPLETE deactivate with the right status", () => {
    const active = tourReducer(tourReducer(state, { type: "START" }), { type: "GO_TO", stepIndex: 4 });
    expect(tourReducer(active, { type: "SKIP" })).toMatchObject({ active: false, status: "skipped" });
    const closed = tourReducer(active, { type: "CLOSE" });
    expect(closed).toMatchObject({ active: false, status: "idle", stepIndex: 4 });
    expect(tourReducer(active, { type: "COMPLETE" })).toMatchObject({ active: false, status: "completed" });
    // SKIP / CLOSE on an inactive tour are no-ops.
    expect(tourReducer(state, { type: "SKIP" })).toBe(state);
    expect(tourReducer(state, { type: "CLOSE" })).toBe(state);
  });

  it("SET_TRANSITIONING toggles and is cleared on exit", () => {
    let s = tourReducer(state, { type: "START" });
    s = tourReducer(s, { type: "SET_TRANSITIONING", value: true });
    expect(s.transitioning).toBe(true);
    expect(tourReducer(s, { type: "SET_TRANSITIONING", value: true })).toBe(s);
    expect(tourReducer(s, { type: "SET_TRANSITIONING", value: false }).transitioning).toBe(false);
    expect(tourReducer(s, { type: "SKIP" }).transitioning).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// DOM helpers (Node env — lightweight fakes, no jsdom)
// ---------------------------------------------------------------------------

type FakeEl = { tagName: string; rect: RectLike; getBoundingClientRect: () => RectLike };

function fakeEl(rect: RectLike): FakeEl {
  const el: FakeEl = { tagName: "DIV", rect, getBoundingClientRect: () => el.rect };
  return el;
}

function fakeRoot() {
  const els = new Map<string, FakeEl>();
  const root = {
    els,
    calls: [] as string[],
    querySelector(selector: string) {
      root.calls.push(selector);
      return (els.get(selector) ?? null) as unknown as Element | null;
    },
  };
  return root;
}

describe("waitForTarget", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("resolves immediately when the target is already mounted", async () => {
    const root = fakeRoot();
    const el = fakeEl({ top: 0, left: 0, width: 50, height: 20 });
    root.els.set('[data-tour="planet-dock"]', el);
    await expect(
      waitForTarget("planet-dock", { root: root as unknown as ParentNode })
    ).resolves.toBe(el);
  });

  it("resolves once the target mounts later (polling fallback)", async () => {
    const root = fakeRoot();
    const promise = waitForTarget("cinema-ab", { root: root as unknown as ParentNode, pollMs: 50 });
    await vi.advanceTimersByTimeAsync(300);
    const el = fakeEl({ top: 10, left: 10, width: 80, height: 30 });
    root.els.set('[data-tour="cinema-ab"]', el);
    await vi.advanceTimersByTimeAsync(60);
    await expect(promise).resolves.toBe(el);
  });

  it("waits until a zero-rect element becomes renderable", async () => {
    const root = fakeRoot();
    const el = fakeEl({ top: 0, left: 0, width: 0, height: 0 });
    root.els.set('[data-tour="war-room"]', el);
    let resolved: unknown = "pending";
    void waitForTarget("war-room", { root: root as unknown as ParentNode, pollMs: 50 }).then(
      (v) => (resolved = v)
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(resolved).toBe("pending");
    el.rect = { top: 0, left: 0, width: 300, height: 400 };
    await vi.advanceTimersByTimeAsync(60);
    expect(resolved).toBe(el);
  });

  it("resolves null after timeout and never returns a zero-rect element", async () => {
    const root = fakeRoot();
    root.els.set('[data-tour="hud-map"]', fakeEl({ top: 0, left: 0, width: 0, height: 10 }));
    const promise = waitForTarget("hud-map", { root: root as unknown as ParentNode, timeoutMs: 400 });
    await vi.advanceTimersByTimeAsync(399);
    let settled = false;
    void promise.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await expect(promise).resolves.toBeNull();
  });

  it("uses the default 2500ms timeout", async () => {
    const root = fakeRoot();
    let resolved: unknown = "pending";
    void waitForTarget("missing", { root: root as unknown as ParentNode }).then((v) => (resolved = v));
    await vi.advanceTimersByTimeAsync(2400);
    expect(resolved).toBe("pending");
    await vi.advanceTimersByTimeAsync(200);
    expect(resolved).toBeNull();
  });

  it("resolves null when the AbortSignal fires and stops polling", async () => {
    const root = fakeRoot();
    const controller = new AbortController();
    const promise = waitForTarget("pulse-feed", {
      root: root as unknown as ParentNode,
      pollMs: 50,
      timeoutMs: 10_000,
      signal: controller.signal,
    });
    await vi.advanceTimersByTimeAsync(120);
    controller.abort();
    await expect(promise).resolves.toBeNull();
    const callsAfterAbort = root.calls.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(root.calls.length).toBe(callsAfterAbort);
  });

  it("resolves null for an already-aborted signal or missing root", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      waitForTarget("x", { root: fakeRoot() as unknown as ParentNode, signal: controller.signal })
    ).resolves.toBeNull();
    // No document in Node and no root passed.
    await expect(waitForTarget("x")).resolves.toBeNull();
  });

  it("never throws on an invalid selector", async () => {
    const root = {
      querySelector: () => {
        throw new SyntaxError("bad selector");
      },
    };
    await expect(waitForTarget("[[[", { root: root as unknown as ParentNode })).resolves.toBeNull();
  });

  it("resolves via MutationObserver before the next poll tick", async () => {
    let trigger = null as (() => void) | null;
    const disconnect = vi.fn();
    class FakeMO {
      constructor(cb: () => void) {
        trigger = cb;
      }
      observe() {}
      disconnect = disconnect;
    }
    vi.stubGlobal("MutationObserver", FakeMO);
    const root = fakeRoot();
    const promise = waitForTarget("hud-quality-qr", { root: root as unknown as ParentNode, pollMs: 10_000 });
    const el = fakeEl({ top: 1, left: 1, width: 20, height: 20 });
    root.els.set('[data-tour="hud-quality-qr"]', el);
    trigger!();
    await expect(promise).resolves.toBe(el);
    expect(disconnect).toHaveBeenCalled();
  });
});

describe("observeTargetRect", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("emits initial rect, coalesces updates via rAF and disposes cleanly", () => {
    const win = new EventTarget();
    vi.stubGlobal("window", win);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    const cancel = vi.fn();
    vi.stubGlobal("cancelAnimationFrame", cancel);
    let roCallback = null as (() => void) | null;
    const roDisconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCallback = cb;
        }
        observe() {}
        disconnect = roDisconnect;
      }
    );

    const el = fakeEl({ top: 0, left: 0, width: 10, height: 10 });
    const seen: RectLike[] = [];
    const dispose = observeTargetRect(el as unknown as HTMLElement, (r) => seen.push(r));
    expect(seen).toEqual([{ top: 0, left: 0, width: 10, height: 10 }]);

    el.rect = { top: 5, left: 5, width: 10, height: 10 };
    win.dispatchEvent(new Event("resize"));
    win.dispatchEvent(new Event("scroll"));
    roCallback!();
    expect(frames).toHaveLength(1); // coalesced
    frames.shift()!(0);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ top: 5, left: 5, width: 10, height: 10 });

    // Unchanged rect does not re-emit.
    win.dispatchEvent(new Event("resize"));
    frames.shift()!(0);
    expect(seen).toHaveLength(2);

    // Pending frame is cancelled on dispose; no further emissions.
    win.dispatchEvent(new Event("resize"));
    dispose();
    expect(cancel).toHaveBeenCalled();
    expect(roDisconnect).toHaveBeenCalled();
    el.rect = { top: 99, left: 99, width: 10, height: 10 };
    win.dispatchEvent(new Event("resize"));
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(seen).toHaveLength(2);
  });
});

describe("attachTourKeyboardListeners", () => {
  let win: EventTarget;

  beforeEach(() => {
    win = new EventTarget();
    vi.stubGlobal("window", win);
  });
  afterEach(() => vi.unstubAllGlobals());

  function press(key: string, target?: Partial<HTMLElement>, extra: Record<string, unknown> = {}) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key, ...extra });
    if (target) Object.defineProperty(event, "target", { value: target });
    win.dispatchEvent(event);
    return event;
  }

  function setup() {
    const handlers = { onNext: vi.fn(), onPrev: vi.fn(), onClose: vi.fn() };
    const dispose = attachTourKeyboardListeners(handlers);
    return { handlers, dispose };
  }

  it("maps ArrowRight / Enter / ArrowLeft / Escape", () => {
    const { handlers, dispose } = setup();
    expect(press("ArrowRight").defaultPrevented).toBe(true);
    press("Enter");
    press("ArrowLeft");
    press("Escape");
    press("a");
    expect(handlers.onNext).toHaveBeenCalledTimes(2);
    expect(handlers.onPrev).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("ignores navigation keys while typing but still honours Escape", () => {
    const { handlers, dispose } = setup();
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      press("ArrowRight", { tagName });
      press("Enter", { tagName });
      press("ArrowLeft", { tagName });
    }
    press("ArrowRight", { tagName: "DIV", isContentEditable: true });
    expect(handlers.onNext).not.toHaveBeenCalled();
    expect(handlers.onPrev).not.toHaveBeenCalled();

    press("Escape", { tagName: "INPUT" });
    press("Escape", { tagName: "DIV", isContentEditable: true });
    expect(handlers.onClose).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("ignores modifier combos and auto-repeat on navigation", () => {
    const { handlers, dispose } = setup();
    press("ArrowRight", undefined, { metaKey: true });
    press("ArrowLeft", undefined, { altKey: true });
    press("ArrowRight", undefined, { repeat: true });
    expect(handlers.onNext).not.toHaveBeenCalled();
    expect(handlers.onPrev).not.toHaveBeenCalled();
    dispose();
  });

  it("disposer removes the listener", () => {
    const { handlers, dispose } = setup();
    dispose();
    press("ArrowRight");
    press("Escape");
    expect(handlers.onNext).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it("is a safe no-op without a window", () => {
    vi.unstubAllGlobals();
    const dispose = attachTourKeyboardListeners({ onNext: vi.fn(), onPrev: vi.fn(), onClose: vi.fn() });
    expect(() => dispose()).not.toThrow();
  });
});
