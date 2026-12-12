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
} from "@/lib/economics";

interface SponsorRoiTabProps {
  jobs: ClipJob[];
  compact?: boolean;
  onSelectSponsor?: (brand: string) => void;
}

function formatEur(n: number): string {
  if (n >= 1_000_000) return `€${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `€${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 2)}K`;
  return `€${n.toLocaleString("en-US")}`;
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2).replace(/\.00$/, "")}K`;
  return String(n);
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
    sim.costPerClipUsd === preset.costPerClipUsd &&
    sim.costPerClipEur === preset.costPerClipEur &&
    sim.nibiruConversionRatePct === preset.nibiruConversionRatePct &&
    sim.avgNibiruPassEur === preset.avgNibiruPassEur &&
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

  const sponsorRows = useMemo(() => aggregateSponsorAttribution(jobs), [jobs]);
  const roi = useMemo(() => calculateFestivalRoi(sim), [sim]);
  const conservativeRoi = useMemo(
    () => calculateFestivalRoi(CONSERVATIVE_ROI_PRESET),
    []
  );
  const targetRoi = useMemo(() => calculateFestivalRoi(TARGET_ROI_PRESET), []);

  const totalVisibleSec = sponsorRows.reduce(
    (sum, r) => sum + r.cumulativeVisibleSec,
    0
  );
  const totalLiveEmv = sponsorRows.reduce(
    (sum, r) => sum + r.estimatedEmvEur,
    0
  );

  const handleExportSponsorReport = (format: "csv" | "json") => {
    const filename = `encorecut-sponsor-proof-of-performance.${format}`;
    let blob: Blob;
    if (format === "json") {
      blob = new Blob(
        [
          JSON.stringify(
            {
              generated_at: new Date().toISOString(),
              event: "Beach, Please! × NIBIRU 2027",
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
      {/* Partner Exposure Cards */}
      <section className={`glass-panel ${compact ? "p-4" : "p-6"}`}>
        <div className={`flex flex-wrap items-end justify-between gap-3 ${compact ? "mb-4" : "mb-6"}`}>
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#D9FF00]">
              <Award className="h-3.5 w-3.5 shrink-0" />
              Partner Proof-of-Performance
            </div>
            <h2 className={`mt-1 font-bold text-[#F5F7FB] ${compact ? "text-base" : "text-xl"}`}>
              Stage Brand Visibility Across Fan Reels
            </h2>
            <p className="mt-1 text-[11px] text-[#9AA3B2]">
              Tracks sponsor screen-time across fan reels &amp; estimates Earned Media Value (€3 CPM weighted by clip Viral Score).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 font-mono-tech text-xs">
            <div>
              <div className="text-[10px] uppercase text-[#9AA3B2]">
                Total Exposure
              </div>
              <div className="mt-0.5 text-base font-bold text-[#F5F7FB]">
                {totalVisibleSec.toFixed(1)}s
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[#9AA3B2]">
                Sample EMV
              </div>
              <div className="mt-0.5 text-base font-bold text-[#FBBF24]">
                €{totalLiveEmv.toFixed(2)}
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
            compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-5"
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
                <span className={`truncate font-bold text-[#F5F7FB] ${compact ? "text-xs" : "text-base"}`}>
                  {row.brand}
                </span>
                {onSelectSponsor && row.clipCount > 0 && (
                  <span className="shrink-0 font-mono-tech text-[9px] font-bold uppercase text-[#00E5FF]">
                    View →
                  </span>
                )}
              </div>
              <div className={`mt-2 font-mono-tech font-bold text-[#D9FF00] ${compact ? "text-xl" : "text-2xl"}`}>
                {row.cumulativeVisibleSec.toFixed(1)}s
              </div>
              <div className="mt-1 text-xs text-[#9AA3B2]">
                {row.clipCount} reels • €{row.estimatedEmvEur.toFixed(2)} EMV
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 text-[11px] text-[#9AA3B2]">
                <span className="capitalize">
                  {row.clipCount > 0
                    ? row.dominantSentiment.replace("_", " ")
                    : "—"}
                </span>
                <span className="font-mono-tech font-semibold text-[#F5F7FB]">
                  {row.clipCount > 0
                    ? `${Math.round(row.meanConfidence * 100)}%`
                    : "—"}
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Beach, Please! (150K) -> NIBIRU 2027 Season ROI Simulator */}
      <section className={`glass-panel ${compact ? "p-4" : "p-6"}`}>
        <div className={`flex flex-wrap items-end justify-between gap-3 ${compact ? "mb-4" : "mb-6"}`}>
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#FBBF24]">
              <Calculator className="h-3.5 w-3.5 shrink-0" />
              Beach, Please! × NIBIRU 2027 Economics
            </div>
            <h2 className={`mt-1 font-bold text-[#F5F7FB] ${compact ? "text-base" : "text-xl"}`}>
              Beach, Please! (150K) → NIBIRU 2027 ROI Simulator
            </h2>
            <p className="mt-1 text-xs text-[#9AA3B2]">
              ~€0.023 per reel (~€{roi.costFor50kReelsEur.toLocaleString("en-US")}{" "}
              for 50K reels) • 74-Day Black Sea Festival City Season
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSim(CONSERVATIVE_ROI_PRESET)}
              className={`rounded-full px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                isConservativeActive
                  ? "bg-[#F5F7FB] text-[#090B10]"
                  : "glass-pill text-[#9AA3B2] hover:text-[#F5F7FB]"
              }`}
            >
              Conservative (10% Opt-In)
            </button>
            <button
              type="button"
              onClick={() => setSim(TARGET_ROI_PRESET)}
              className={`rounded-full px-4 py-2 text-xs font-bold transition-colors cursor-pointer ${
                isTargetActive
                  ? "bg-[#D9FF00] text-[#07070A]"
                  : "glass-pill text-[#9CA3AF] hover:text-[#F7F7F2]"
              }`}
            >
              Target (25% Opt-In)
            </button>
          </div>
        </div>

        {/* Clean Sliders */}
        <div
          className={`grid grid-cols-1 gap-3 ${
            compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"
          }`}
        >
          <div className="glass-inset p-4">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Fan Opt-In Rate</span>
              <span className="font-mono-tech font-bold text-[#7DD3FC]">
                {sim.optInRatePct}%
              </span>
            </div>
            <input
              type="range"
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

          <div className="glass-inset p-4">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Reels per Fan</span>
              <span className="font-mono-tech font-bold text-[#FBBF24]">
                {sim.clipsPerOptedInFan.toFixed(1)}×
              </span>
            </div>
            <input
              type="range"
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

          <div className="glass-inset p-4">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Organic CPM</span>
              <span className="font-mono-tech font-bold text-[#F5F7FB]">
                €{sim.cpmEur}
              </span>
            </div>
            <input
              type="range"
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
              European social benchmark
            </div>
          </div>

          <div className="glass-inset p-4">
            <div className="flex justify-between text-xs">
              <span className="text-[#9AA3B2]">Sponsor Partners</span>
              <span className="font-mono-tech font-bold text-[#F5F7FB]">
                {sim.sponsorPartnersCount} brands
              </span>
            </div>
            <input
              type="range"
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
            <div className="mt-1.5 text-[11px] text-[#667085]">
              €{(sim.sponsorFeePerPartnerEur / 1000).toFixed(0)}K / partner /
              season
            </div>
          </div>
        </div>

        {/* Scannable Projected Outputs */}
        <div
          className={`mt-5 grid grid-cols-1 gap-3 ${
            compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"
          }`}
        >
          <div className="glass-inset min-w-0 p-3.5">
            <div className="text-[10px] uppercase tracking-wider text-[#9AA3B2]">
              Projected Views
            </div>
            <div className={`font-mono-tech mt-1 font-bold text-[#F5F7FB] ${compact ? "text-lg" : "text-2xl"}`}>
              {formatCount(roi.viewsLow)}–{formatCount(roi.viewsHigh)}
            </div>
            <div className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
              {formatCount(roi.totalClips)} reels • €
              {Math.round(roi.computeCostEur).toLocaleString("en-US")} compute
            </div>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#D9FF00]/40 bg-[#D9FF00]/10 p-3.5 backdrop-blur-md">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#D9FF00]">
              Earned Media Value
            </div>
            <div className={`font-mono-tech mt-1 font-bold text-[#F7F7F2] ${compact ? "text-lg" : "text-2xl"}`}>
              {formatEur(roi.emvLowEur)}–{formatEur(roi.emvHighEur)}
            </div>
            <div className="mt-1 text-[11px] text-[#9CA3AF]">
              at €{sim.cpmEur} CPM
            </div>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#FF4D1C]/40 bg-[#FF4D1C]/10 p-3.5 backdrop-blur-md">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#FF4D1C]">
              NIBIRU Pass Cross-Sell
            </div>
            <div className={`font-mono-tech mt-1 font-bold text-[#F5F7FB] ${compact ? "text-lg" : "text-2xl"}`}>
              {formatEur(roi.nibiruPassRevenueEur)}
            </div>
            <div className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
              {roi.nibiruCrossSoldPasses.toLocaleString("en-US")} cross-sold
              passes
            </div>
          </div>

          <div className="glass-inset min-w-0 p-3.5">
            <div className="text-[10px] uppercase tracking-wider text-[#9AA3B2]">
              Partner Tier Revenue
            </div>
            <div className={`font-mono-tech mt-1 font-bold text-[#F5F7FB] ${compact ? "text-lg" : "text-2xl"}`}>
              {formatEur(roi.b2bSponsorSeasonRevenueEur)}
            </div>
            <div className="mt-1 font-mono-tech text-[11px] text-[#9AA3B2]">
              {sim.sponsorPartnersCount} partners × €
              {(sim.sponsorFeePerPartnerEur / 1000).toFixed(0)}K / season
            </div>
          </div>
        </div>

        {/* Blended Season Projection Summary Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#7DD3FC]/25 bg-[#7DD3FC]/[0.07] px-4 py-3 text-xs">
          <div className="text-[#9AA3B2]">
            <span className="font-semibold text-[#F5F7FB]">
              Total Season Value (EMV + Tour Passes + Partner Tier):
            </span>{" "}
            <span className="font-mono-tech font-bold text-[#F5F7FB]">
              {formatEur(roi.totalDirectAndEmvLowEur)}–
              {formatEur(roi.totalDirectAndEmvHighEur)}
            </span>{" "}
            on{" "}
            <span className="font-mono-tech text-[#F5F7FB]">
              €{Math.round(roi.computeCostEur).toLocaleString("en-US")}
            </span>{" "}
            compute
          </div>
          <div className="font-mono-tech font-bold text-[#7DD3FC]">
            {roi.roiMultipleLow}×–{roi.roiMultipleHigh}× blended compute ROI
          </div>
        </div>

        {/* Calm Benchmark Reference */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-white/10 pt-5 text-xs text-[#9AA3B2] sm:grid-cols-2">
          <div>
            <span className="font-semibold text-[#F5F7FB]">
              Conservative 10%:
            </span>{" "}
            {formatCount(conservativeRoi.totalClips)} reels •{" "}
            {formatEur(conservativeRoi.emvLowEur)}–
            {formatEur(conservativeRoi.emvHighEur)} EMV +{" "}
            {formatEur(conservativeRoi.nibiruPassRevenueEur)} tour passes
          </div>
          <div>
            <span className="font-semibold text-[#F5F7FB]">Target 25%:</span>{" "}
            {formatCount(targetRoi.totalClips)} reels •{" "}
            {formatEur(targetRoi.emvLowEur)}–{formatEur(targetRoi.emvHighEur)}{" "}
            EMV + {formatEur(targetRoi.nibiruPassRevenueEur)} tour passes
          </div>
        </div>
      </section>
    </div>
  );
}
