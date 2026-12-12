import { describe, expect, it } from "vitest";
import { ClipJobSchema, type ClipJob } from "@/lib/schema";
import { aggregateSponsorAttribution } from "@/lib/economics";
import {
  buildSponsorDetections,
  canonicalBrand,
  formatAppearances,
  mergeIntervals,
  sponsorSourceOf,
} from "@/lib/sponsors";

function job(
  id: string,
  sponsors: Array<{ brand: string; visible_sec: number; confidence: number }>,
  meta: ClipJob["meta"] = {}
): ClipJob {
  return {
    job_id: id,
    status: "completed",
    fan: { contact: "+40700000000", channel: "whatsapp", ugc_consent: true, stage_qr: "main" },
    audio_match: {
      artist: "Test Artist",
      track_title: "Test Song",
      match_method: "acrcloud",
      confidence: 0.9,
      sync_offset_sec: 0,
      studio_preview_url: "/api/media/previews/x.mp3",
    },
    video_analysis: {
      peak_start_sec: 0,
      peak_end_sec: 10,
      viral_score: 80,
      brand_safe: true,
      detected_sponsors: sponsors,
    },
    outputs: {
      raw_video_url: `/api/media/raw/${id}.mp4`,
      rendered_reel_url: `/api/media/reels/${id}.mp4`,
      artist_approval: "auto_approved",
      compute_cost_usd: 0.02,
    },
    meta,
  } as ClipJob;
}

describe("brand name canonicalization", () => {
  it("maps spelling variants onto one brand", () => {
    for (const v of ["Coca Cola", "COCA-COLA", "Coca-Cola®", "coke", "cocacola"]) {
      expect(canonicalBrand(v)).toBe("Coca-Cola");
    }
    expect(canonicalBrand("BT")).toBe("Banca Transilvania");
    expect(canonicalBrand("e-MAG")).toBe("eMAG");
    expect(canonicalBrand("Bere Ursus")).toBe("Ursus");
    expect(canonicalBrand("  Red   Bull ")).toBe("Red Bull");
    expect(canonicalBrand("   ")).toBe("");
  });
});

describe("screen time from intervals", () => {
  it("merges overlapping intervals", () => {
    expect(mergeIntervals([[5, 8], [0, 2], [1, 3], [7, 9]])).toEqual([[0, 3], [5, 9]]);
  });

  it("counts overlapping and duplicate reports once, clamped to the clip", () => {
    const { sponsors, appearances } = buildSponsorDetections(
      [
        { brand: "Coca Cola", confidence: 0.9, appearances: [{ start_sec: 2, end_sec: 6 }] },
        { brand: "COCA-COLA", confidence: 0.7, appearances: [{ start_sec: 4, end_sec: 8 }] },
        { brand: "eMAG", confidence: 0.8, appearances: [{ start_sec: 18, end_sec: 30 }] },
      ],
      20
    );
    const coke = sponsors.find((s) => s.brand === "Coca-Cola");
    expect(coke).toEqual({ brand: "Coca-Cola", visible_sec: 6, confidence: 0.9 });
    expect(sponsors.find((s) => s.brand === "eMAG")?.visible_sec).toBe(2);
    expect(appearances).toEqual([
      { brand: "Coca-Cola", start_sec: 2, end_sec: 8 },
      { brand: "eMAG", start_sec: 18, end_sec: 20 },
    ]);
    expect(formatAppearances(appearances)).toBe("0:02–0:08, 0:18–0:20");
  });

  it("gives a single-frame sighting half a second and drops low-confidence guesses", () => {
    const { sponsors } = buildSponsorDetections(
      [
        { brand: "Ursus", confidence: 0.8, appearances: [{ start_sec: 3, end_sec: 3 }] },
        { brand: "Bumbu", confidence: 0.2, appearances: [{ start_sec: 0, end_sec: 10 }] },
      ],
      15
    );
    expect(sponsors).toEqual([{ brand: "Ursus", visible_sec: 0.5, confidence: 0.8 }]);
  });

  it("returns nothing when the model saw no brands", () => {
    expect(buildSponsorDetections([], 30)).toEqual({ sponsors: [], appearances: [] });
    expect(buildSponsorDetections(undefined, 30)).toEqual({ sponsors: [], appearances: [] });
  });
});

describe("sponsor attribution aggregation", () => {
  it("dedupes name variants within a clip and splits measured vs estimated", () => {
    const measured = job(
      "clip_a",
      [
        { brand: "Coca Cola", visible_sec: 4, confidence: 0.9 },
        { brand: "COCA-COLA", visible_sec: 3, confidence: 0.6 },
      ],
      {
        duration_sec: 5,
        sponsor_source: "gemini_detected",
        sponsor_appearances: [
          { brand: "Coca-Cola", start_sec: 0, end_sec: 2 },
          { brand: "Coca-Cola", start_sec: 3, end_sec: 5 },
        ],
      }
    );
    const estimated = job("clip_b", [{ brand: "Coca-Cola", visible_sec: 2, confidence: 0.5 }], {
      sponsor_source: "timetable_estimate",
    });
    expect(ClipJobSchema.safeParse(measured).success).toBe(true);

    const rows = aggregateSponsorAttribution([measured, estimated]);
    const coke = rows.find((r) => r.brand === "Coca-Cola")!;
    expect(coke.clipCount).toBe(2);
    expect(coke.cumulativeVisibleSec).toBeCloseTo(7, 5); // 5 (capped at clip length) + 2
    expect(coke.measuredVisibleSec).toBeCloseTo(5, 5);
    expect(coke.estimatedVisibleSec).toBeCloseTo(2, 5);
    expect(coke.appearanceCount).toBe(2);
    expect(rows.filter((r) => r.brand.toLowerCase().includes("coca"))).toHaveLength(1);
  });

  it("infers the source of older jobs from the video adapter", () => {
    expect(sponsorSourceOf({ adapters: { video: "gemini_live" } })).toBe("gemini_detected");
    expect(sponsorSourceOf({})).toBe("timetable_estimate");
    expect(sponsorSourceOf({ sponsor_source: "not_analyzed" })).toBe("not_analyzed");
  });
});
