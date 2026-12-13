/**
 * EncoreCut interactive spotlight tour — step catalogue + completion persistence.
 *
 * Pure data + storage helpers only (no React, no DOM querying). The UI layer
 * resolves each step's `target` against `[data-tour="<target>"]` elements.
 */

export const TOUR_STORAGE_KEY = "encorecut_interactive_guide_v2_done";

export type TourPlacement = "top" | "bottom" | "left" | "right";

export type TourPlanetId = "capture" | "cinema" | "war-room" | "feed" | null;

export interface TourStep {
  /** Stable step identifier. */
  id: string;
  /** Matches `[data-tour="<target>"]` in the DOM. */
  target: string;
  /** Planet the camera must focus before the target mounts (`null` = Solar System orbit). */
  planetId: TourPlanetId;
  /** Optional moon/sub-view to open on the focused planet. */
  moonId?: string | null;
  /** Concise uppercase monospace badge. */
  tag: string;
  /** Tight Space Grotesk headline. */
  title: string;
  /** Concise 1–2 sentence plain-English explanation. */
  description: string;
  /** EncoreCut palette accent. */
  accent: string;
  preferredPlacement: TourPlacement;
  /** Spotlight padding around the target (px). */
  padding: number;
  /** Spotlight corner radius (px). */
  borderRadius?: number;
  /** When true, the spotlit target stays clickable through the overlay. */
  allowTargetClick?: boolean;
}

export const INTERACTIVE_TOUR_STEPS: readonly TourStep[] = Object.freeze([
  {
    id: "planet-dock",
    target: "planet-dock",
    planetId: null,
    moonId: null,
    tag: "NAV · ORBIT",
    title: "Jump between stations",
    description:
      "Use the 01–05 dock to warp straight to any planet, or click and drag planets right in orbit.",
    accent: "#D9FF00",
    preferredPlacement: "top",
    padding: 8,
    borderRadius: 999,
  },
  {
    id: "live-concerts",
    target: "live-concerts",
    planetId: null,
    moonId: null,
    tag: "LIVE · STAGES",
    title: "Follow live concerts",
    description:
      "Filter to stages playing right now. Each set is tagged live, and the stage list opens upward from the pill.",
    accent: "#FF2A85",
    preferredPlacement: "top",
    padding: 8,
    borderRadius: 999,
  },
  {
    id: "capture-studio",
    target: "capture-studio",
    planetId: "capture",
    moonId: "sample-clips",
    tag: "01 · CAPTURE & SOUND",
    title: "Drop a clip or film live",
    description:
      "Upload a concert clip or record one on the spot, then sync the studio audio or apply EQ mastering.",
    accent: "#D9FF00",
    preferredPlacement: "left",
    padding: 8,
    borderRadius: 14,
  },
  {
    id: "cinema-ab",
    target: "cinema-ab",
    planetId: "cinema",
    moonId: "watch-ab",
    tag: "02 · REEL CINEMA",
    title: "Hear the A/B difference",
    description:
      "Preview mastered 9:16 reels and toggle A/B Listen to switch between the raw crowd mic and the studio master.",
    accent: "#FF2A85",
    preferredPlacement: "left",
    padding: 8,
    borderRadius: 999,
    allowTargetClick: true,
  },
  {
    id: "pulse-feed",
    target: "pulse-feed",
    planetId: "feed",
    moonId: "for-you",
    tag: "04 · PULSE FEED",
    title: "Scroll the fan feed",
    description:
      "Swipe through the vertical feed across For You, Following and Trending, or publish your own reels.",
    accent: "#00E5FF",
    preferredPlacement: "bottom",
    padding: 8,
    borderRadius: 999,
  },
  {
    id: "war-room",
    target: "war-room",
    planetId: "war-room",
    moonId: "live-clips",
    tag: "03 · WAR ROOM",
    title: "Run the festival desk",
    description:
      "Filter live clips, approve artist rights, stitch multi-angle Supercuts and watch campaign telemetry.",
    accent: "#FF4D1C",
    preferredPlacement: "left",
    padding: 8,
    borderRadius: 12,
  },
  {
    id: "hud-map",
    target: "hud-map",
    planetId: null,
    moonId: null,
    tag: "MAP · M",
    title: "Back in orbit",
    description:
      "Open the 2D System & Multiverse Map anytime with M to warp between stations or universes.",
    accent: "#00E5FF",
    preferredPlacement: "bottom",
    padding: 8,
    borderRadius: 999,
  },
  {
    id: "hud-quality-qr",
    target: "hud-quality-qr",
    planetId: null,
    moonId: null,
    tag: "GFX · QR",
    title: "Tune graphics, share the stage",
    description:
      "Switch 3D graphics quality on the fly, including 2D mode, or pop open the Stage QR for instant phone uploads.",
    accent: "#D9FF00",
    preferredPlacement: "bottom",
    padding: 8,
    borderRadius: 999,
  },
] satisfies TourStep[]);

export function getTotalTourSteps(): number {
  return INTERACTIVE_TOUR_STEPS.length;
}

export function getTourStep(index: number): TourStep | null {
  if (!Number.isInteger(index) || index < 0 || index >= INTERACTIVE_TOUR_STEPS.length) {
    return null;
  }
  return INTERACTIVE_TOUR_STEPS[index] ?? null;
}

/**
 * Resolve the browser's localStorage without throwing (SSR, sandboxed iframes,
 * and privacy modes can all throw on property access).
 */
function defaultStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined") return null;
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

function pickStorage<T>(storage: T | null | undefined): T | Storage | null {
  // Explicit `null` means "no storage"; `undefined` means "use the default".
  if (storage === null) return null;
  return storage ?? defaultStorage();
}

export function hasTourCompleted(storage?: Pick<Storage, "getItem"> | null): boolean {
  const target = pickStorage(storage);
  if (!target) return false;
  try {
    return target.getItem(TOUR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markTourCompleted(storage?: Pick<Storage, "setItem"> | null): void {
  const target = pickStorage(storage);
  if (!target) return;
  try {
    target.setItem(TOUR_STORAGE_KEY, "1");
  } catch {
    // Quota exceeded / private mode — completion simply won't persist.
  }
}

export function resetTourCompletion(storage?: Pick<Storage, "removeItem"> | null): void {
  const target = pickStorage(storage);
  if (!target) return;
  try {
    target.removeItem(TOUR_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}
