import { describe, expect, it } from "vitest";
import { ClipJobSchema } from "@/lib/schema";
import {
  aggregateSponsorAttribution,
  calculateFestivalRoi,
  CONSERVATIVE_ROI_PRESET,
  TARGET_ROI_PRESET,
} from "@/lib/economics";

describe("ClipJob locked Zod contract & Festival Unit Economics", () => {
  const validJob = {
    job_id: "clip_9f2a1",
    status: "completed" as const,
    fan: {
      contact: "+40722419820",
      channel: "whatsapp" as const,
      ugc_consent: true,
      stage_qr: "main_stage_beach_please",
    },
    audio_match: {
      artist: "The Motans",
      track_title: "Weekend Pe Litoral",
      match_method: "acrcloud" as const,
      confidence: 0.88,
      sync_offset_sec: 4.2,
      studio_preview_url: "/api/media/previews/the-motans.mp3",
    },
    video_analysis: {
      peak_start_sec: 2.0,
      peak_end_sec: 14.0,
      viral_score: 92,
      brand_safe: true,
      detected_sponsors: [
        { brand: "Coca-Cola", visible_sec: 6.4, confidence: 0.91 },
      ],
    },
    outputs: {
      raw_video_url: "/api/media/raw/clip_9f2a1.mp4",
      rendered_reel_url: "/api/media/reels/clip_9f2a1.mp4",
      artist_approval: "auto_approved" as const,
      compute_cost_usd: 0.024,
    },
  };

  it("validates exact locked top-level ClipJob payload", () => {
    const res = ClipJobSchema.safeParse(validJob);
    expect(res.success).toBe(true);
  });

  it("rejects unauthorized extra top-level keys outside meta", () => {
    const mutated = {
      ...validJob,
      unexpected_top_level_field: "forbidden",
    };
    const res = ClipJobSchema.safeParse(mutated);
    expect(res.success).toBe(false);
  });

  it("allows extra UI helper fields strictly inside optional meta", () => {
    const withMeta = {
      ...validJob,
      meta: {
        stage_label: "Main Stage — Beach, Please!",
        crowd_sentiment: "euphoric" as const,
        raw_mean_db: -21.4,
        raw_peak_db: -1.8,
        mastered_mean_db: -14.1,
        mastered_peak_db: -0.5,
        approved_at: "2027-07-08T22:18:00.000Z",
      },
    };
    const res = ClipJobSchema.safeParse(withMeta);
    expect(res.success).toBe(true);
  });

  it("calculates exact Conservative (10%) and Target (25%) Beach, Please! -> NIBIRU 2027 ROI figures", () => {
    const conservative = calculateFestivalRoi(CONSERVATIVE_ROI_PRESET);
    expect(conservative.costFor50kReelsEur).toBe(1150);
    expect(conservative.totalClips).toBe(22500);
    expect(conservative.viewsLow).toBe(18_000_000);
    expect(conservative.viewsHigh).toBe(45_000_000);
    expect(conservative.emvLowEur).toBe(54_000);
    expect(conservative.emvHighEur).toBe(135_000);
    expect(conservative.nibiruPassRevenueEur).toBe(20_250);
    expect(conservative.b2bSponsorSeasonRevenueEur).toBe(250_000);

    const target = calculateFestivalRoi(TARGET_ROI_PRESET);
    expect(target.totalClips).toBe(56250);
    expect(target.viewsLow).toBe(45_000_000);
    expect(target.viewsHigh).toBe(112_500_000);
    expect(target.emvLowEur).toBe(135_000);
    expect(target.emvHighEur).toBe(337_500);
    expect(target.nibiruPassRevenueEur).toBe(50_625);
    expect(target.b2bSponsorSeasonRevenueEur).toBe(250_000);
  });

  it("aggregates sponsor attribution across festival partners", () => {
    const rows = aggregateSponsorAttribution([validJob]);
    const coke = rows.find((r) => r.brand === "Coca-Cola");
    expect(coke).toBeDefined();
    expect(coke?.clipCount).toBe(1);
    expect(coke?.cumulativeVisibleSec).toBe(6.4);
    expect(coke?.meanConfidence).toBe(0.91);
  });
});
