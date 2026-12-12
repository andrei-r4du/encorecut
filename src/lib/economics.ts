import type { ClipJob } from "./schema";
import { FESTIVAL_SPONSORS } from "./schema";
import { canonicalBrand, sponsorSourceOf } from "./sponsors";

export interface RoiSimulationInput {
  attendees: number; // Beach, Please! default: 150,000
  optInRatePct: number; // Conservative: 10%, Target: 25%
  clipsPerOptedInFan: number; // Default: 1.5 (10% of 150k * 1.5 = 22.5k; 25% * 1.5 = 56.25k)
  viewsPerClipLow: number; // 800
  viewsPerClipHigh: number; // 2,000
  cpmEur: number; // €3.00 CPM
  costPerClipUsd: number; // ~$0.025
  costPerClipEur: number; // ~€0.023
  nibiruConversionRatePct: number; // 1.5% of opted-in fans -> cross-sold passes (at €90 avg pass => 15k * 1.5% * €90 = €20,250; 37.5k * 1.5% * €90 = €50,625)
  avgNibiruPassEur: number; // €90
  sponsorPartnersCount: number; // 25 partners
  sponsorFeePerPartnerEur: number; // €10,000/season => €250,000/season
}

export interface RoiSimulationResult {
  optedInFans: number;
  totalClips: number;
  computeCostUsd: number;
  computeCostEur: number;
  costFor50kReelsEur: number;
  viewsLow: number;
  viewsHigh: number;
  emvLowEur: number;
  emvHighEur: number;
  nibiruCrossSoldPasses: number;
  nibiruPassRevenueEur: number;
  b2bSponsorSeasonRevenueEur: number;
  totalDirectAndEmvLowEur: number;
  totalDirectAndEmvHighEur: number;
  roiMultipleLow: number;
  roiMultipleHigh: number;
}

export const DEFAULT_ROI_BASE = {
  attendees: 150_000,
  clipsPerOptedInFan: 1.5,
  viewsPerClipLow: 800,
  viewsPerClipHigh: 2_000,
  cpmEur: 3,
  costPerClipUsd: 0.025,
  costPerClipEur: 0.023,
  nibiruConversionRatePct: 1.5,
  avgNibiruPassEur: 90,
  sponsorPartnersCount: 25,
  sponsorFeePerPartnerEur: 10_000,
} as const;

export const CONSERVATIVE_ROI_PRESET: RoiSimulationInput = {
  ...DEFAULT_ROI_BASE,
  optInRatePct: 10,
};

export const TARGET_ROI_PRESET: RoiSimulationInput = {
  ...DEFAULT_ROI_BASE,
  optInRatePct: 25,
};

export function calculateFestivalRoi(
  input: RoiSimulationInput
): RoiSimulationResult {
  const optedInFans = Math.round(input.attendees * (input.optInRatePct / 100));
  const totalClips = Math.round(optedInFans * input.clipsPerOptedInFan);
  const computeCostUsd = Number((totalClips * input.costPerClipUsd).toFixed(2));
  const computeCostEur = Number((totalClips * input.costPerClipEur).toFixed(2));
  const costFor50kReelsEur = Math.round(50_000 * input.costPerClipEur);

  const viewsLow = totalClips * input.viewsPerClipLow;
  const viewsHigh = totalClips * input.viewsPerClipHigh;

  const emvLowEur = Math.round((viewsLow / 1000) * input.cpmEur);
  const emvHighEur = Math.round((viewsHigh / 1000) * input.cpmEur);

  const exactCrossSoldPasses =
    optedInFans * (input.nibiruConversionRatePct / 100);
  const nibiruCrossSoldPasses = Math.round(exactCrossSoldPasses);
  const nibiruPassRevenueEur = Math.round(
    exactCrossSoldPasses * input.avgNibiruPassEur
  );

  const b2bSponsorSeasonRevenueEur =
    input.sponsorPartnersCount * input.sponsorFeePerPartnerEur;

  const totalDirectAndEmvLowEur =
    emvLowEur + nibiruPassRevenueEur + b2bSponsorSeasonRevenueEur;
  const totalDirectAndEmvHighEur =
    emvHighEur + nibiruPassRevenueEur + b2bSponsorSeasonRevenueEur;

  const roiMultipleLow =
    computeCostEur > 0
      ? Number((totalDirectAndEmvLowEur / computeCostEur).toFixed(1))
      : 0;
  const roiMultipleHigh =
    computeCostEur > 0
      ? Number((totalDirectAndEmvHighEur / computeCostEur).toFixed(1))
      : 0;

  return {
    optedInFans,
    totalClips,
    computeCostUsd,
    computeCostEur,
    costFor50kReelsEur,
    viewsLow,
    viewsHigh,
    emvLowEur,
    emvHighEur,
    nibiruCrossSoldPasses,
    nibiruPassRevenueEur,
    b2bSponsorSeasonRevenueEur,
    totalDirectAndEmvLowEur,
    totalDirectAndEmvHighEur,
    roiMultipleLow,
    roiMultipleHigh,
  };
}

export interface SponsorAttributionRow {
  brand: string;
  clipCount: number;
  cumulativeVisibleSec: number;
  /** Seconds measured on screen by the vision model (subset of cumulativeVisibleSec). */
  measuredVisibleSec: number;
  /** Seconds taken from the stage timetable because no clip analysis was available. */
  estimatedVisibleSec: number;
  /** Number of separate on-screen appearances (measured clips only). */
  appearanceCount: number;
  meanConfidence: number;
  dominantSentiment: "euphoric" | "high_energy" | "chill";
  estimatedViews: number;
  estimatedEmvEur: number;
}

export function aggregateSponsorAttribution(
  jobs: ClipJob[]
): SponsorAttributionRow[] {
  const brandMap = new Map<
    string,
    {
      clips: number;
      visibleSec: number;
      measuredSec: number;
      estimatedSec: number;
      appearances: number;
      confSum: number;
      viralSum: number;
      sentiments: Record<"euphoric" | "high_energy" | "chill", number>;
    }
  >();
  const emptyStats = () => ({
    clips: 0,
    visibleSec: 0,
    measuredSec: 0,
    estimatedSec: 0,
    appearances: 0,
    confSum: 0,
    viralSum: 0,
    sentiments: { euphoric: 0, high_energy: 0, chill: 0 },
  });

  for (const brand of FESTIVAL_SPONSORS) {
    brandMap.set(brand, emptyStats());
  }

  for (const job of jobs) {
    if (job.meta?.rejected) continue;
    const sentiment = job.meta?.crowd_sentiment ?? "high_energy";
    const source = sponsorSourceOf(job.meta);
    const duration = job.meta?.duration_sec;
    // One entry per brand per clip: "Coca Cola" + "COCA-COLA" in the same clip is one brand,
    // and its screen time can never exceed the clip length.
    const perClip = new Map<string, { sec: number; conf: number }>();
    for (const sp of job.video_analysis.detected_sponsors) {
      const brand = canonicalBrand(sp.brand);
      if (!brand) continue;
      const prev = perClip.get(brand);
      const sec = (prev?.sec ?? 0) + sp.visible_sec;
      perClip.set(brand, {
        sec: duration && duration > 0 ? Math.min(duration, sec) : sec,
        conf: Math.max(prev?.conf ?? 0, sp.confidence),
      });
    }
    const appearanceCounts = new Map<string, number>();
    for (const a of job.meta?.sponsor_appearances ?? []) {
      const brand = canonicalBrand(a.brand);
      appearanceCounts.set(brand, (appearanceCounts.get(brand) ?? 0) + 1);
    }
    for (const [brand, { sec, conf }] of perClip) {
      const existing = brandMap.get(brand) ?? emptyStats();
      existing.clips += 1;
      existing.visibleSec += sec;
      if (source === "gemini_detected") existing.measuredSec += sec;
      else existing.estimatedSec += sec;
      existing.appearances += appearanceCounts.get(brand) ?? 0;
      existing.confSum += conf;
      existing.viralSum += job.video_analysis.viral_score;
      existing.sentiments[sentiment] += 1;
      brandMap.set(brand, existing);
    }
  }

  const rows: SponsorAttributionRow[] = [];
  for (const [brand, stats] of brandMap.entries()) {
    const meanConfidence =
      stats.clips > 0 ? Number((stats.confSum / stats.clips).toFixed(2)) : 0;
    const avgViral = stats.clips > 0 ? stats.viralSum / stats.clips : 0;
    // Scale projected clip reach from viral score (800 to 2,200 views per organic reel share)
    const viewsPerClip = Math.round(800 + (avgViral / 100) * 1400);
    const estimatedViews = stats.clips * viewsPerClip;
    // €3 CPM weighted by brand visibility factor
    const visibilityFactor =
      stats.clips > 0 ? Math.min(1.5, Math.max(0.4, stats.visibleSec / (stats.clips * 5))) : 0;
    const estimatedEmvEur = Number(
      ((estimatedViews / 1000) * 3 * visibilityFactor).toFixed(2)
    );

    let dominantSentiment: "euphoric" | "high_energy" | "chill" = "high_energy";
    if (
      stats.sentiments.euphoric >= stats.sentiments.high_energy &&
      stats.sentiments.euphoric >= stats.sentiments.chill &&
      stats.sentiments.euphoric > 0
    ) {
      dominantSentiment = "euphoric";
    } else if (
      stats.sentiments.chill > stats.sentiments.high_energy &&
      stats.sentiments.chill > stats.sentiments.euphoric
    ) {
      dominantSentiment = "chill";
    }

    rows.push({
      brand,
      clipCount: stats.clips,
      cumulativeVisibleSec: Number(stats.visibleSec.toFixed(1)),
      measuredVisibleSec: Number(stats.measuredSec.toFixed(1)),
      estimatedVisibleSec: Number(stats.estimatedSec.toFixed(1)),
      appearanceCount: stats.appearances,
      meanConfidence,
      dominantSentiment,
      estimatedViews,
      estimatedEmvEur,
    });
  }

  return rows.sort((a, b) => b.cumulativeVisibleSec - a.cumulativeVisibleSec);
}
