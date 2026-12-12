"use client";

import { useMemo, useState } from "react";
import { Award, Calculator, Download } from "lucide-react";
import type { ClipJob } from "@/lib/schema";
import {
  aggregateSponsorAttribution,
  calculateFestivalRoi,
  CONSERVATIVE_ROI_PRESET,
  TARGET_ROI_PRESET,
  type RoiSimulationInput,
  type SponsorAttributionRow,
} from "@/lib/economics";

interface SponsorRoiTabProps {
  jobs: ClipJob[];
  compact?: boolean;
  onSelectSponsor?: (brand: string) => void;
}

const USD_TO_EUR_RATE = 0.92;

const BRAND_CANONICAL_ALIASES: Record<string, string> = {
  burn: "Burn Energy",
  "burn energy": "Burn Energy",
  "coca cola": "Coca-Cola",
  "coca-cola": "Coca-Cola",
  "banca transilvania": "Banca Transilvania",
  emag: "eMAG",
  bumbu: "Bumbu",
  ursus: "Ursus",
};

function canonicalizeBrand(raw: string): string {
  const trimmed = raw.trim();
  const key = trimmed.toLowerCase().replace(/\s+/g, " ");
  return BRAND_CANONICAL_ALIASES[key] ?? trimmed;
}

function formatEur(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "€0";
  if (n >= 1_000_000) return `€${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) {
    const k = n / 1000;
    return `€${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return `€${Math.round(n).toLocaleString("en-US")}`;
}

function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return String(Math.round(n));
}

function matchesPreset(
  sim: RoiSimulationInput,
  preset: RoiSimulationInput
): boolean {
  return (
    sim.attendees === preset.attendees &&
    sim.optInRatePct === preset.optInRatePct &&
    sim.clipsPerOptedInFan === preset.clipsPerOptedInFan &&
    sim.viewsPerClipLow === preset.viewsPerClipLow &&
    sim.viewsPerClipHigh === preset.viewsPerClipHigh &&
    sim.cpmEur === preset.cpmEur &&
    sim.sponsorPartnersCount === preset.sponsorPartnersCount &&
    sim.sponsorFeePerPartnerEur === preset.sponsorFeePerPartnerEur
  );
}

export function SponsorRoiTab({
  jobs,
  compact = false,
  onSelectSponsor,
}: SponsorRoiTabProps) {
  const [sim, setSim] = useState<RoiSimulationInput>(TARGET_ROI_PRESET);
  const isConservativeActive = matchesPreset(sim, CONSERVATIVE_ROI_PRESET);
  const isTargetActive = matchesPreset(sim, TARGET_ROI_PRESET);

  // Ready, non-rejected clips power all live session telemetry
  const readyJobs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          !j.meta?.rejected &&
          j.status !== "failed" &&
          j.status !== "processing"
      ),
    [jobs]
  );

  // Canonicalize brand aliases (e.g. BURN + Burn Energy -> Burn Energy) before aggregating
  const normalizedJobs = useMemo<ClipJob[]>(
    () =>
      readyJobs.map((job) => ({
        ...job,
        video_analysis: {
          ...job.video_analysis,
          detected_sponsors: job.video_analysis.detected_sponsors.map((sp) => ({
            ...sp,
            brand: canonicalizeBrand(sp.brand),
          })),
        },
      })),
    [readyJobs]
  );

  // Observed average compute cost directly from real rendered clips
  const observedCompute = useMemo(() => {
    const costs = readyJobs
      .map((j) => j.outputs.compute_cost_usd)
      .filter((c) => Number.isFinite(c) && c > 0);
    const avgUsd =
      costs.length > 0
        ? costs.reduce((sum, c) => sum + c, 0) / costs.length
        : TARGET_ROI_PRESET.costPerClipUsd;
    const avgEur = Number((avgUsd * USD_TO_EUR_RATE).toFixed(4));
    return { avgUsd, avgEur, sampleCount: costs.length };
  }, [readyJobs]);

  // Scale observed sample EMV dynamically with the user's selected Organic CPM
  const sponsorRows = useMemo<SponsorAttributionRow[]>(() => {
    const baseRows = aggregateSponsorAttribution(normalizedJobs);
    const cpmMultiplier = sim.cpmEur / 3;
    return baseRows.map((row) => ({
      ...row,
      estimatedEmvEur: Number((row.estimatedEmvEur * cpmMultiplier).toFixed(2)),
    }));
  }, [normalizedJobs, sim.cpmEur]);

  const effectiveSim = useMemo<RoiSimulationInput>(
    () => ({
      ...sim,
      costPerClipUsd: observedCompute.avgUsd,
      costPerClipEur: observedCompute.avgEur,
    }),
    [observedCompute.avgEur, observedCompute.avgUsd, sim]
  );

  const roi = useMemo(
    () => calculateFestivalRoi(effectiveSim),
    [effectiveSim]
  );

  const totalVisibleSec = useMemo(
    () => sponsorRows.reduce((sum, r) => sum + r.cumulativeVisibleSec, 0),
    [sponsorRows]
  );
  const totalLiveEmv = useMemo(
    () => sponsorRows.reduce((sum, r) => sum + r.estimatedEmvEur, 0),
    [sponsorRows]
  );
  const totalLiveViews = useMemo(
    () => sponsorRows.reduce((sum, r) => sum + r.estimatedViews, 0),
    [sponsorRows]
  );
  const activeBrandCount = useMemo(
    () => sponsorRows.filter((r) => r.clipCount > 0).length,
    [sponsorRows]
  );

  // Grounded financial separation:
  // 1) Direct Cash Revenue (Ticket Cross-Sell + Sponsor Packages)
  // 2) Non-Cash Earned Media Value (EMV)
  // 3) Scale-invariant Media Compute Efficiency (EMV / FFmpeg Compute, never inflated by fixed sponsor fees)
  const directCashRevenueEur =
    roi.nibiruPassRevenueEur + roi.b2bSponsorSeasonRevenueEur;
  const computeEcpmLowEur =
    roi.viewsHigh > 0 ? roi.computeCostEur / (roi.viewsHigh / 1000) : 0;
  const computeEcpmHighEur =
    roi.viewsLow > 0 ? roi.computeCostEur / (roi.viewsLow / 1000) : 0;
  const emvPerComputeLow =
    roi.computeCostEur > 0
      ? Math.round(roi.emvLowEur / roi.computeCostEur)
      : 0;
  const emvPerComputeHigh =
    roi.computeCostEur > 0
      ? Math.round(roi.emvHighEur / roi.computeCostEur)
      : 0;

  const handleExportSponsorReport = (format: "csv" | "json") => {
    const filename = `encorecut-sponsor-proof-of-performance.${format}`;
    let blob: Blob;
    if (format === "json") {
      blob = new Blob(
        [
          JSON.stringify(
            {
              generated_at: new Date().toISOString(),
              event: "EncoreCut Live Season",
              total_visible_sec: Number(totalVisibleSec.toFixed(1)),
              total_live_emv_eur: Number(totalLiveEmv.toFixed(2)),
              sponsors: sponsorRows,
              season_projection: roi,
            },
            null,
            2
          ),
        ],
        { type: "application/json;charset=utf-8;" }
      );
    } else {
      const header = [
        "brand",
        "clip_count",
        "cumulative_visible_sec",
        "mean_confidence",
        "dominant_sentiment",
        "estimated_views",
        "estimated_emv_eur",
      ];
      const rows = sponsorRows.map((r) =>
        [
          `"${r.brand.replace(/"/g, '""')}"`,
          r.clipCount,
          r.cumulativeVisibleSec,
          r.meanConfidence,
          r.dominantSentiment,
          r.estimatedViews,
          r.estimatedEmvEur,
        ].join(",")
      );
      blob = new Blob([[header.join(","), ...rows].join("\n")], {
        type: "text/csv;charset=utf-8;",
      });
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className={compact ? "space-y-5" : "space-y-8"}>
      {/* Observed Live Session Attribution */}
      <section className={`glass-panel ${compact ? "p-4 sm:p-5" : "p-6"}`}>
        <div
          className={`flex flex-wrap items-end justify-between gap-3 ${compact ? "mb-4" : "mb-6"}`}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#D9FF00]">
              <Award className="h-3.5 w-3.5 shrink-0" />
              Live Proof-of-Performance
            </div>
            <h2
              className={`mt-1 font-bold text-[#F5F7FB] ${compact ? "text-base" : "text-xl"}`}
            >
              Stage Brand Visibility
            </h2>
            <p className="mt-0.5 text-xs text-[#9AA3B2]">
              Measured across {readyJobs.length}{" "}
              {readyJobs.length === 1 ? "rendered reel" : "rendered reels"} •{" "}
              {activeBrandCount} detected{" "}
              {activeBrandCount === 1 ? "brand" : "brands"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 font-mono-tech text-xs">
            <div>
              <div className="text-[10px] uppercase text-[#9AA3B2]">
                Total Airtime
              </div>
              <div className="mt-0.5 text-base font-bold text-[#F5F7FB]">
                {totalVisibleSec.toFixed(1)}s
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[#9AA3B2]">
                Sample EMV (€{sim.cpmEur} CPM)
              </div>
              <div className="mt-0.5 text-base font-bold text-[#FBBF24]">
                €{totalLiveEmv.toFixed(2)}
              </div>
              <div className="text-[10px] text-[#667085]">
                {formatCount(totalLiveViews)} est. views
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleExportSponsorReport("csv")}
                className="liquid-cta inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[10px] font-bold uppercase cursor-pointer"
              >
                <Download className="h-3 w-3" />
                CSV
              </button>
              <button
                type="button"
                onClick={() => handleExportSponsorReport("json")}
                className="glass-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[10px] font-bold uppercase text-[#F7F7F2] hover:border-[#D9FF00]/60 cursor-pointer"
              >
                <Download className="h-3 w-3" />
                JSON
              </button>
            </div>
          </div>
        </div>

        <div
          className={`grid grid-cols-1 gap-3 ${
            compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"
          }`}
        >
          {sponsorRows.map((row) => (
            <button
              key={row.brand}
              type="button"
              onClick={() => onSelectSponsor?.(row.brand)}
              disabled={!onSelectSponsor}
              title={
                onSelectSponsor
                  ? `Filter Live Clips by ${row.brand}`
                  : undefined
              }
              className={`glass-inset min-w-0 text-left transition-colors ${
                compact ? "p-3" : "p-4"
              } ${
                onSelectSponsor
                  ? "cursor-pointer hover:border-[#D9FF00]/60"
                  : ""
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className={`truncate font-bold text-[#F5F7FB] ${compact ? "text-xs" : "text-base"}`}
                >
                  {row.brand}
                </span>
                {onSelectSponsor && row.clipCount > 0 && (
                  <span className="shrink-0 font-mono-tech text-[9px] font-bold uppercase text-[#00E5FF]">
                    View →
                  </span>
                )}
              </div>
              <div
                className={`mt-2 font-mono-tech font-bold text-[#D9FF00] ${compact ? "text-xl" : "text-2xl"}`}
              >
                {row.cumulativeVisibleSec.toFixed(1)}s
              </div>
              <div className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
                {row.clipCount} {row.clipCount === 1 ? "reel" : "reels"} • €
                {row.estimatedEmvEur.toFixed(2)} EMV
              </div>
              <div className="mt-2.5 flex items-center justify-between border-t border-white/10 pt-2 text-[11px] text-[#9AA3B2]">
                <span className="capitalize">
                  {row.clipCount > 0
                    ? row.dominantSentiment.replace("_", " ")
                    : "—"}
                </span>
                <span className="font-mono-tech font-semibold text-[#F5F7FB]">
                  {row.clipCount > 0
                    ? `${Math.round(row.meanConfidence * 100)}% conf`
                    : "—"}
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Season Economics & Attribution Simulator */}
      <section className={`glass-panel ${compact ? "p-4 sm:p-5" : "p-6"}`}>
        <div
          className={`flex flex-wrap items-end justify-between gap-3 ${compact ? "mb-4" : "mb-6"}`}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#FBBF24]">
              <Calculator className="h-3.5 w-3.5 shrink-0" />
              Season Simulator
            </div>
            <h2
              className={`mt-1 font-bold text-[#F5F7FB] ${compact ? "text-base" : "text-xl"}`}
            >
              Festival Economics Model
            </h2>
            <p className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
              {sim.attendees.toLocaleString("en-US")} attendees • Observed
              render avg €{observedCompute.avgEur.toFixed(3)}/reel ($
              {observedCompute.avgUsd.toFixed(3)})
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSim(CONSERVATIVE_ROI_PRESET)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                isConservativeActive
                  ? "bg-[#F5F7FB] text-[#090B10]"
                  : "glass-pill text-[#9AA3B2] hover:text-[#F5F7FB]"
              }`}
            >
              Conservative (10%)
            </button>
            <button
              type="button"
              onClick={() => setSim(TARGET_ROI_PRESET)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                isTargetActive
                  ? "bg-[#D9FF00] text-[#07070A]"
                  : "glass-pill text-[#9CA3AF] hover:text-[#F7F7F2]"
              }`}
            >
              Target (25%)
            </button>
          </div>
        </div>

        {/* Interactive Assumption Sliders */}
        <div
          className={`grid grid-cols-1 gap-3 ${
            compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"
          }`}
        >
          <div className="glass-inset p-3.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Fan Opt-In Rate</span>
              <span className="font-mono-tech font-bold text-[#7DD3FC]">
                {sim.optInRatePct}%
              </span>
            </div>
            <input
              type="range"
              aria-label="Fan Opt-In Rate"
              min={5}
              max={40}
              step={1}
              value={sim.optInRatePct}
              onChange={(e) =>
                setSim((prev) => ({
                  ...prev,
                  optInRatePct: Number(e.target.value),
                }))
              }
              className="mt-3 w-full accent-[#7DD3FC]"
            />
            <div className="mt-1.5 font-mono-tech text-[11px] text-[#667085]">
              {roi.optedInFans.toLocaleString("en-US")} opted-in CRM leads
            </div>
          </div>

          <div className="glass-inset p-3.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Reels per Fan</span>
              <span className="font-mono-tech font-bold text-[#FBBF24]">
                {sim.clipsPerOptedInFan.toFixed(1)}×
              </span>
            </div>
            <input
              type="range"
              aria-label="Reels per Fan"
              min={1.0}
              max={3.0}
              step={0.1}
              value={sim.clipsPerOptedInFan}
              onChange={(e) =>
                setSim((prev) => ({
                  ...prev,
                  clipsPerOptedInFan: Number(e.target.value),
                }))
              }
              className="mt-3 w-full accent-[#FBBF24]"
            />
            <div className="mt-1.5 font-mono-tech text-[11px] text-[#667085]">
              {formatCount(roi.totalClips)} studio-synced reels
            </div>
          </div>

          <div className="glass-inset p-3.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Organic CPM</span>
              <span className="font-mono-tech font-bold text-[#F5F7FB]">
                €{sim.cpmEur}
              </span>
            </div>
            <input
              type="range"
              aria-label="Organic CPM"
              min={1}
              max={10}
              step={0.5}
              value={sim.cpmEur}
              onChange={(e) =>
                setSim((prev) => ({
                  ...prev,
                  cpmEur: Number(e.target.value),
                }))
              }
              className="mt-3 w-full accent-[#7DD3FC]"
            />
            <div className="mt-1.5 text-[11px] text-[#667085]">
              Paid social media benchmark
            </div>
          </div>

          <div className="glass-inset p-3.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Sponsor Packages</span>
              <span className="font-mono-tech font-bold text-[#F5F7FB]">
                {sim.sponsorPartnersCount} brands
              </span>
            </div>
            <input
              type="range"
              aria-label="Sponsor Packages"
              min={5}
              max={40}
              step={1}
              value={sim.sponsorPartnersCount}
              onChange={(e) =>
                setSim((prev) => ({
                  ...prev,
                  sponsorPartnersCount: Number(e.target.value),
                }))
              }
              className="mt-3 w-full accent-[#FBBF24]"
            />
            <div className="mt-1.5 font-mono-tech text-[11px] text-[#667085]">
              €{(sim.sponsorFeePerPartnerEur / 1000).toFixed(0)}K / brand /
              season
            </div>
          </div>
        </div>

        {/* Projected Outcomes — Cleanly Separating Media Value vs Direct Cash */}
        <div
          className={`mt-4 grid grid-cols-1 gap-3 ${
            compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"
          }`}
        >
          <div className="glass-inset min-w-0 p-3.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#9AA3B2]">
              Projected Organic Reach
            </div>
            <div
              className={`font-mono-tech mt-1.5 font-bold text-[#F5F7FB] ${compact ? "text-lg" : "text-xl"}`}
            >
              {formatCount(roi.viewsLow)}–{formatCount(roi.viewsHigh)}
            </div>
            <div className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
              {sim.viewsPerClipLow.toLocaleString("en-US")}–
              {sim.viewsPerClipHigh.toLocaleString("en-US")} views / reel
            </div>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#D9FF00]/40 bg-[#D9FF00]/10 p-3.5 backdrop-blur-md">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#D9FF00]">
              Earned Media Value
            </div>
            <div
              className={`font-mono-tech mt-1.5 font-bold text-[#F7F7F2] ${compact ? "text-lg" : "text-xl"}`}
            >
              {formatEur(roi.emvLowEur)}–{formatEur(roi.emvHighEur)}
            </div>
            <div className="mt-1 font-mono-tech text-[11px] text-[#9CA3AF]">
              Non-cash media value @ €{sim.cpmEur} CPM
            </div>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#FF4D1C]/40 bg-[#FF4D1C]/10 p-3.5 backdrop-blur-md">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#FF4D1C]">
              Direct Pass Cross-Sell
            </div>
            <div
              className={`font-mono-tech mt-1.5 font-bold text-[#F5F7FB] ${compact ? "text-lg" : "text-xl"}`}
            >
              {formatEur(roi.nibiruPassRevenueEur)}
            </div>
            <div className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
              {sim.nibiruConversionRatePct}% conv (
              {roi.nibiruCrossSoldPasses.toLocaleString("en-US")}) × €
              {sim.avgNibiruPassEur}
            </div>
          </div>

          <div className="glass-inset min-w-0 p-3.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#9AA3B2]">
              Direct Sponsor Tier
            </div>
            <div
              className={`font-mono-tech mt-1.5 font-bold text-[#F5F7FB] ${compact ? "text-lg" : "text-xl"}`}
            >
              {formatEur(roi.b2bSponsorSeasonRevenueEur)}
            </div>
            <div className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
              {sim.sponsorPartnersCount} partners × €
              {(sim.sponsorFeePerPartnerEur / 1000).toFixed(0)}K / season
            </div>
          </div>
        </div>

        {/* Grounded Unit Economics Summary (Direct Cash vs Compute eCPM) */}
        <div className="mt-4 grid grid-cols-1 gap-3 rounded-2xl border border-[#7DD3FC]/25 bg-[#7DD3FC]/[0.07] p-4 text-xs sm:grid-cols-3">
          <div>
            <div className="font-mono-tech text-[10px] uppercase tracking-wider text-[#9AA3B2]">
              Direct Cash Revenue
            </div>
            <div className="font-mono-tech mt-1 text-base font-bold text-[#F5F7FB]">
              {formatEur(directCashRevenueEur)}
            </div>
            <div className="mt-0.5 text-[11px] text-[#9AA3B2]">
              Passes + Sponsor tier (excl. EMV)
            </div>
          </div>

          <div>
            <div className="font-mono-tech text-[10px] uppercase tracking-wider text-[#9AA3B2]">
              Est. Render Compute
            </div>
            <div className="font-mono-tech mt-1 text-base font-bold text-[#F5F7FB]">
              {formatEur(roi.computeCostEur)}
            </div>
            <div className="mt-0.5 font-mono-tech text-[11px] text-[#9AA3B2]">
              €{computeEcpmLowEur.toFixed(2)}–€{computeEcpmHighEur.toFixed(2)} /
              1K views
            </div>
          </div>

          <div>
            <div className="font-mono-tech text-[10px] uppercase tracking-wider text-[#9AA3B2]">
              Media Compute Leverage
            </div>
            <div className="font-mono-tech mt-1 text-base font-bold text-[#7DD3FC]">
              {emvPerComputeLow}×–{emvPerComputeHigh}×
            </div>
            <div className="mt-0.5 text-[11px] text-[#9AA3B2]">
              EMV per €1 render compute
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
