/**
 * Sponsor / brand screen-time helpers shared by the pipeline (server) and the War Room (client).
 *
 * Screen time is computed from the *intervals* in which a brand is visible, merged so that
 * overlapping or duplicate reports of the same brand are never counted twice, instead of
 * trusting a single "visible seconds" guess.
 */

import { FESTIVAL_SPONSORS, type DetectedSponsor } from "@/lib/schema";

export interface SponsorAppearance {
  brand: string;
  start_sec: number;
  end_sec: number;
}

export type SponsorSource = "gemini_detected" | "timetable_estimate" | "not_analyzed";

/** Normalized alias -> canonical brand name. Keys are produced by `aliasKey`. */
const BRAND_ALIASES: Record<string, string> = {
  "coca cola": "Coca-Cola",
  cocacola: "Coca-Cola",
  coke: "Coca-Cola",
  "coca cola zero": "Coca-Cola",
  "coke zero": "Coca-Cola",
  "banca transilvania": "Banca Transilvania",
  "banca transilvania bt": "Banca Transilvania",
  "bt banca transilvania": "Banca Transilvania",
  bt: "Banca Transilvania",
  emag: "eMAG",
  "e mag": "eMAG",
  "emag ro": "eMAG",
  bumbu: "Bumbu",
  ursus: "Ursus",
  "ursus beer": "Ursus",
  "bere ursus": "Ursus",
  burn: "Burn Energy",
  "burn energy": "Burn Energy",
};

for (const brand of FESTIVAL_SPONSORS) BRAND_ALIASES[aliasKey(brand)] = brand;

function aliasKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[®™©]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** "COCA COLA", "Coca-Cola®", "coke" -> "Coca-Cola"; unknown brands keep their own spelling. */
export function canonicalBrand(raw: string): string {
  const key = aliasKey(raw);
  if (!key) return "";
  const known = BRAND_ALIASES[key];
  if (known) return known;
  return raw.trim().replace(/\s+/g, " ").slice(0, 40);
}

/** Union of [start, end] intervals, sorted. */
export function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  const sorted = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1] + 0.05) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

export interface RawSponsorReport {
  brand?: string;
  confidence?: number;
  /** Seconds visible as estimated by the model (used only when no intervals are given). */
  visible_sec?: number;
  appearances?: Array<{ start_sec?: number; end_sec?: number }>;
}

/** A sample at 2 fps means "seen in this frame": give point sightings half a second. */
const MIN_SIGHTING_SEC = 0.5;
/** Below this the model is guessing; such reports are dropped (prevents phantom logos). */
export const MIN_SPONSOR_CONFIDENCE = 0.35;

/**
 * Turns raw model reports into per-brand screen time: canonical names, intervals clamped to
 * the clip, duplicates merged, low-confidence guesses dropped, sorted by screen time.
 */
export function buildSponsorDetections(
  reports: RawSponsorReport[] | undefined,
  durationSec: number
): { sponsors: DetectedSponsor[]; appearances: SponsorAppearance[] } {
  const dur = Math.max(0, durationSec);
  const byBrand = new Map<
    string,
    { intervals: Array<[number, number]>; confidence: number; estimateSec: number }
  >();

  for (const r of reports ?? []) {
    const brand = canonicalBrand(String(r.brand ?? ""));
    const confidence = Number(r.confidence);
    if (!brand || !Number.isFinite(confidence) || confidence < MIN_SPONSOR_CONFIDENCE) continue;

    const entry = byBrand.get(brand) ?? { intervals: [], confidence: 0, estimateSec: 0 };
    entry.confidence = Math.max(entry.confidence, Math.min(1, confidence));
    for (const a of r.appearances ?? []) {
      let s = Number(a.start_sec);
      let e = Number(a.end_sec);
      if (!Number.isFinite(s)) continue;
      if (!Number.isFinite(e) || e < s) e = s;
      if (e - s < MIN_SIGHTING_SEC) e = s + MIN_SIGHTING_SEC;
      s = Math.max(0, Math.min(dur, s));
      e = Math.max(0, Math.min(dur, e));
      if (e > s) entry.intervals.push([s, e]);
    }
    const est = Number(r.visible_sec);
    if (Number.isFinite(est) && est > 0) entry.estimateSec = Math.max(entry.estimateSec, Math.min(dur, est));
    byBrand.set(brand, entry);
  }

  const sponsors: DetectedSponsor[] = [];
  const appearances: SponsorAppearance[] = [];
  for (const [brand, { intervals, confidence, estimateSec }] of byBrand) {
    const merged = mergeIntervals(intervals);
    const measured = merged.reduce((sum, [s, e]) => sum + (e - s), 0);
    const visible = merged.length > 0 ? measured : estimateSec;
    if (visible < 0.3) continue;
    sponsors.push({
      brand,
      visible_sec: Number(visible.toFixed(1)),
      confidence: Number(confidence.toFixed(2)),
    });
    for (const [s, e] of merged) {
      appearances.push({ brand, start_sec: Number(s.toFixed(2)), end_sec: Number(e.toFixed(2)) });
    }
  }
  sponsors.sort((a, b) => b.visible_sec - a.visible_sec);
  appearances.sort((a, b) => a.start_sec - b.start_sec);
  return { sponsors, appearances };
}

/** Where a job's sponsor numbers came from (older jobs are inferred from the video adapter). */
export function sponsorSourceOf(meta: {
  sponsor_source?: SponsorSource;
  adapters?: { video?: string };
} | undefined): SponsorSource {
  if (meta?.sponsor_source) return meta.sponsor_source;
  return meta?.adapters?.video === "gemini_live" ? "gemini_detected" : "timetable_estimate";
}

/** "0:03–0:07, 0:12–0:15" */
export function formatAppearances(list: SponsorAppearance[]): string {
  const t = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  };
  return list.map((a) => `${t(a.start_sec)}–${t(a.end_sec)}`).join(", ");
}
