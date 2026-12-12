/** Pure helpers shared by server, 3D plugin and pages (no Node / DOM APIs). */

export const MAX_ORBIT_PLANETS = 3;
/** One orbit slot swaps to the next concert every ROTATE_MS (so each concert stays ~3× this). */
export const ROTATE_MS = 6000;

export const LIVE_ACCENTS = ["#FF2A85", "#00E5FF", "#FF4D1C", "#B9A6FF", "#D9FF00"];

export function accentFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return LIVE_ACCENTS[h % LIVE_ACCENTS.length];
}

/**
 * Deterministic rotation shared by the 3D planets and the /live page, so both agree
 * which concerts are "in orbit" without talking to each other.
 * Every tick exactly one slot (tick % 3) receives the next concert in the list.
 * Returns concert ids per slot (null = empty slot).
 */
export function computeOrbitSlots(
  ids: string[],
  nowMs: number,
  slots = MAX_ORBIT_PLANETS,
  rotateMs = ROTATE_MS
): Array<string | null> {
  const n = ids.length;
  const out: Array<string | null> = Array.from({ length: slots }, () => null);
  if (n === 0) return out;
  if (n <= slots) {
    ids.forEach((id, i) => (out[i] = id));
    return out;
  }
  const p = Math.floor(nowMs / rotateMs);
  for (let k = 0; k < slots; k++) {
    const q = p - k; // the k-th most recent concert introduced
    out[((q % slots) + slots) % slots] = ids[((q % n) + n) % n];
  }
  return out;
}

export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export interface PovSignal {
  id: string;
  distanceM: number | null;
  accuracyM: number | null;
  loudnessDb: number | null;
}

/**
 * HOTTEST POV = the fan closest to the stage, detected automatically:
 *  1. GPS distance to the stage (only fixes with accuracy ≤ 120 m count),
 *  2. otherwise crowd loudness at the phone mic (closer to the PA = louder).
 * Only crowned when there's a clear winner, so the badge appears "sometimes", not always.
 * `previous` keeps the crown steady while the race is too close to call.
 */
export function pickHottestPov(povs: PovSignal[], previous: string | null = null): string | null {
  if (povs.length < 2) return null;

  const geo = povs
    .filter((p) => p.distanceM !== null && (p.accuracyM ?? 999) <= 120)
    .sort((a, b) => a.distanceM! - b.distanceM!);

  if (geo.length >= 2) {
    const [best, second] = geo;
    const margin = Math.max(5, ((best.accuracyM ?? 20) + (second.accuracyM ?? 20)) / 4);
    if (second.distanceM! - best.distanceM! >= margin) return best.id;
  } else if (geo.length === 1 && geo[0].distanceM! <= 40) {
    return geo[0].id;
  }

  const loud = povs
    .filter((p) => p.loudnessDb !== null)
    .sort((a, b) => b.loudnessDb! - a.loudnessDb!);
  if (loud.length >= 2 && loud[0].loudnessDb! - loud[1].loudnessDb! >= 3) {
    return loud[0].id;
  }

  // Too close to call: keep the current crown if that POV is still near the top.
  const ranked = geo.length >= 2 ? geo : loud;
  if (previous && ranked.slice(0, 2).some((p) => p.id === previous)) return previous;
  return null;
}

export function formatDistance(m: number | null | undefined): string | null {
  if (m === null || m === undefined || !Number.isFinite(m)) return null;
  if (m < 1000) return `${Math.max(1, Math.round(m))} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}
