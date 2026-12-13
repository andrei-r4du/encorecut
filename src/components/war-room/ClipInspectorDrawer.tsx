"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, Code2, Copy, Loader2, SlidersHorizontal, X } from "lucide-react";
import type { ClipJob } from "@/lib/schema";
import {
  TrackSearchPicker,
  type SelectedCatalogTrack,
} from "@/components/TrackSearchPicker";
import { sanitizeMediaUrl } from "@/components/security/sanitize";

interface ClipInspectorDrawerProps {
  job: ClipJob | null;
  onClose: () => void;
  onJobUpdated?: (job: ClipJob) => void;
}

export function ClipInspectorDrawer({
  job,
  onClose,
  onJobUpdated,
}: ClipInspectorDrawerProps) {
  const [copied, setCopied] = useState(false);
  const [remasterTrack, setRemasterTrack] =
    useState<SelectedCatalogTrack | null>(null);
  const [remasterMode, setRemasterMode] = useState<"eq_master" | "replace">(
    "replace"
  );
  const [crowdBedPct, setCrowdBedPct] = useState(10);
  const [useManualSyncOffset, setUseManualSyncOffset] = useState(false);
  const [manualSyncOffset, setManualSyncOffset] = useState(
    job?.audio_match.sync_offset_sec ?? 0
  );
  const [reprocessing, setReprocessing] = useState(false);
  const [reprocessError, setReprocessError] = useState<string | null>(null);
  const [reprocessSuccess, setReprocessSuccess] = useState<string | null>(null);

  useEffect(() => {
    setCopied(false);
    setRemasterTrack(null);
    setReprocessError(null);
    setReprocessSuccess(null);
    setRemasterMode(
      job?.meta?.audio_mode === "eq_master" ? "eq_master" : "replace"
    );
    setCrowdBedPct(
      typeof job?.meta?.crowd_bed_pct === "number"
        ? job.meta.crowd_bed_pct
        : 10
    );
    // Reset the manual sync offset AND the override switch, or the next
    // reprocess would silently reuse the previous clip's offset and skip
    // phase-lock detection for a clip whose checkbox was never ticked.
    setManualSyncOffset(job?.audio_match.sync_offset_sec ?? 0);
    setUseManualSyncOffset(false);
  }, [
    job?.job_id,
    job?.meta?.audio_mode,
    job?.meta?.crowd_bed_pct,
    job?.audio_match.sync_offset_sec,
  ]);

  if (!job) return null;

  const safeRawVideoUrl = sanitizeMediaUrl(job.outputs.raw_video_url) ?? undefined;
  const safeRenderedReelUrl = sanitizeMediaUrl(job.outputs.rendered_reel_url) ?? undefined;

  const handleReprocess = async () => {
    setReprocessing(true);
    setReprocessError(null);
    setReprocessSuccess(null);
    try {
      const res = await fetch(`/api/clips/${encodeURIComponent(job.job_id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reprocess",
          audio_mode: remasterMode,
          crowd_bed_pct: crowdBedPct,
          sync_offset_sec:
            remasterMode === "replace" && useManualSyncOffset
              ? manualSyncOffset
              : undefined,
          force_studio_replace:
            remasterMode === "replace" && useManualSyncOffset,
          override_artist: remasterTrack?.artist,
          override_track_title: remasterTrack?.track_title,
          override_preview_url:
            remasterTrack?.source === "deezer_live"
              ? remasterTrack.preview_url
              : undefined,
          override_cover_medium: remasterTrack?.album_cover_medium,
          override_cover_xl: remasterTrack?.album_cover_xl,
          override_stream_url: remasterTrack?.stream_url,
        }),
      });
      const data = (await res.json()) as { job?: ClipJob; error?: string };
      if (!res.ok || !data.job) {
        throw new Error(data.error || "Failed to re-master clip.");
      }
      onJobUpdated?.(data.job);
      setRemasterTrack(null);
      setReprocessSuccess(
        `Master updated (${remasterMode === "eq_master" ? "EQ Master" : "Studio Replace"})`
      );
    } catch (err) {
      setReprocessError(
        err instanceof Error ? err.message : "Re-mastering failed."
      );
    } finally {
      setReprocessing(false);
    }
  };

  const contractJson = JSON.stringify(
    {
      job_id: job.job_id,
      status: job.status,
      fan: job.fan,
      audio_match: job.audio_match,
      video_analysis: job.video_analysis,
      outputs: job.outputs,
    },
    null,
    2
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(contractJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Clip Inspector"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-covers-scene="mobile"
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-md"
    >
      <div className="glass-modal flex h-full w-full max-w-2xl flex-col border-l border-white/15">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-5">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-lg font-bold tracking-tight text-[#F5F7FB]">
                {job.audio_match.artist} — {job.audio_match.track_title}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                  job.status === "completed"
                    ? "bg-[#7DD3FC]/15 text-[#7DD3FC]"
                    : job.status === "needs_review"
                      ? "bg-[#FB7185]/15 text-[#FB7185]"
                      : "bg-[#FBBF24]/15 text-[#FBBF24]"
                }`}
              >
                {job.status.replace("_", " ")}
              </span>
              {job.meta?.adapters?.video === "gemini_live" && (
                <span className="rounded-full border border-[#D9FF00]/40 bg-[#D9FF00]/12 px-2 py-0.5 font-mono-tech text-[10px] font-bold uppercase text-[#D9FF00]">
                  Gemini Live
                </span>
              )}
            </div>
            <div className="mt-1 font-mono-tech text-xs text-[#9AA3B2]">
              {job.job_id} • {job.meta?.stage_label ?? job.fan.stage_qr} •{" "}
              {job.fan.contact.trim() || "Anonymous fan"}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="glass-pill rounded-full p-2 text-[#9AA3B2] hover:text-[#F5F7FB] transition-colors cursor-pointer"
            aria-label="Close Inspector"
          >
            <X className="pointer-events-none h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto p-6">
          {/* Key Numbers */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="glass-inset p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#9AA3B2]">
                Score
              </div>
              <div className="font-mono-tech mt-1 text-xl font-bold text-[#7DD3FC]">
                {job.video_analysis.viral_score}
              </div>
            </div>
            <div className="glass-inset p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#9AA3B2]">
                Sync Offset
              </div>
              <div className="font-mono-tech mt-1 text-xl font-bold text-[#F5F7FB]">
                +{job.audio_match.sync_offset_sec.toFixed(2)}s
              </div>
            </div>
            <div className="glass-inset p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#9AA3B2]">
                Match Conf
              </div>
              <div className="font-mono-tech mt-1 text-xl font-bold text-[#F5F7FB]">
                {Math.round(job.audio_match.confidence * 100)}%
              </div>
            </div>
            <div className="glass-inset p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[#9AA3B2]">
                Render Cost
              </div>
              <div className="font-mono-tech mt-1 text-xl font-bold text-[#F5F7FB]">
                ${job.outputs.compute_cost_usd.toFixed(3)}
              </div>
            </div>
          </div>

          {/* Acoustic Proof Telemetry (Measured FFmpeg Before/After dB + DSP Chain + Sync Verification) */}
          {(typeof job.meta?.raw_mean_db === "number" ||
            typeof job.meta?.mastered_mean_db === "number" ||
            job.meta?.mastering_chain ||
            job.meta?.sync_note) && (
            <div className="glass-inset space-y-2.5 px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase text-[#D9FF00]">
                    Acoustic Rescue &amp; Phase-Lock Telemetry
                  </div>
                  <div className="mt-1 font-mono-tech text-[11px] text-[#00E5FF]">
                    {job.meta?.mastering_chain ??
                      "highpass+acompressor+loudnorm+alimiter"}
                  </div>
                </div>
                <div className="flex items-center gap-4 font-mono-tech text-xs">
                  {typeof job.meta?.raw_mean_db === "number" && (
                    <div>
                      <div className="text-[9px] uppercase text-[#9AA3B2]">
                        Raw Mic
                      </div>
                      <div className="font-bold text-[#FF4D1C]">
                        {job.meta.raw_mean_db.toFixed(1)} dB
                      </div>
                    </div>
                  )}
                  {typeof job.meta?.mastered_mean_db === "number" && (
                    <div>
                      <div className="text-[9px] uppercase text-[#9AA3B2]">
                        Mastered
                      </div>
                      <div className="font-bold text-[#D9FF00]">
                        {job.meta.mastered_mean_db.toFixed(1)} dB
                      </div>
                    </div>
                  )}
                </div>
              </div>
              {job.meta?.sync_note && (
                <div className="border-t border-white/10 pt-2 text-[11px] leading-relaxed text-[#CBD5E1]">
                  <span className="font-mono-tech font-bold uppercase text-[#00E5FF]">
                    {job.meta.sync_status === "locked"
                      ? "PHASE LOCKED: "
                      : job.meta.sync_status === "outside_preview_window"
                        ? "SMART SYNC GUARD: "
                        : job.meta.sync_status === "manual_offset"
                          ? "MANUAL SYNC: "
                          : "LIVE SYNC: "}
                  </span>
                  {job.meta.sync_note}
                </div>
              )}
            </div>
          )}

          {/* Side-by-Side Comparison (always bg-black object-contain) */}
          <div>
            <div className="mb-3 text-xs font-semibold uppercase tracking-[0.16em] text-[#9AA3B2]">
              Original Phone Clip vs Studio Master Reel
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="glass-inset p-3">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#FB7185]">
                    Original Phone Mic
                  </span>
                  <span className="text-[#667085]">Raw Audio</span>
                </div>
                <div className="aspect-[9/16] overflow-hidden rounded-xl border border-white/10 bg-black">
                  <video
                    key={`raw-${job.job_id}-${safeRawVideoUrl ?? ""}`}
                    src={safeRawVideoUrl}
                    controls
                    playsInline
                    preload="auto"
                    className="h-full w-full bg-black object-contain"
                  />
                </div>
              </div>

              <div className="glass-inset p-3">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#7DD3FC]">
                    Studio Master Reel
                  </span>
                  <span className="text-[#667085]">1080×1920</span>
                </div>
                <div className="aspect-[9/16] overflow-hidden rounded-xl border border-white/10 bg-black">
                  {safeRenderedReelUrl ? (
                    <video
                      key={`reel-${job.job_id}-${safeRenderedReelUrl}-${job.meta?.updated_at ?? ""}`}
                      src={safeRenderedReelUrl}
                      controls
                      playsInline
                      preload="auto"
                      className="h-full w-full bg-black object-contain"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-[#9AA3B2]">
                      Rendering...
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* War Room Live Song Search & Audio Re-Master */}
          <details className="glass-inset group p-4">
            <summary className="flex list-none items-center justify-between text-xs font-semibold uppercase tracking-[0.16em] text-[#9AA3B2] cursor-pointer">
              <span className="flex items-center gap-2 text-[#F5F7FB]">
                <SlidersHorizontal className="h-4 w-4 text-[#7DD3FC]" />
                Re-Master Audio or Replace Song
              </span>
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-4 space-y-3.5 border-t border-white/10 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-full border border-white/12 bg-black/40 p-1">
                  <button
                    type="button"
                    onClick={() => setRemasterMode("eq_master")}
                    className={`rounded-full px-3 py-1 text-[11px] font-semibold cursor-pointer ${
                      remasterMode === "eq_master"
                        ? "bg-[#2DD4BF] text-[#07090E]"
                        : "text-[#9AA3B2] hover:text-white"
                    }`}
                  >
                    EQ &amp; Master Original
                  </button>
                  <button
                    type="button"
                    onClick={() => setRemasterMode("replace")}
                    className={`rounded-full px-3 py-1 text-[11px] font-semibold cursor-pointer ${
                      remasterMode === "replace"
                        ? "bg-[#7DD3FC] text-[#07090E]"
                        : "text-[#9AA3B2] hover:text-white"
                    }`}
                  >
                    Replace With Studio
                  </button>
                </div>

                {remasterMode === "replace" && (
                  <div className="flex items-center gap-2 text-xs text-[#9AA3B2]">
                    <span>Crowd Bed</span>
                    <input
                      type="range"
                      min={0}
                      max={25}
                      step={1}
                      value={crowdBedPct}
                      onChange={(e) => setCrowdBedPct(Number(e.target.value))}
                      className="w-20 accent-[#7DD3FC]"
                    />
                    <span className="font-mono-tech text-[#F5F7FB]">
                      {crowdBedPct}%
                    </span>
                  </div>
                )}
              </div>

              <TrackSearchPicker
                compact
                selectedTrack={remasterTrack}
                onSelect={setRemasterTrack}
                placeholder="Search any song to replace or tag..."
              />

              {remasterMode === "replace" && (
                <div className="space-y-2 rounded-xl border border-white/10 bg-black/30 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useManualSyncOffset}
                        onChange={(e) => setUseManualSyncOffset(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[#7DD3FC]"
                      />
                      <span>Manual Studio Sync Offset Override</span>
                    </label>
                    <span className="font-mono-tech text-[11px] text-[#7DD3FC]">
                      {useManualSyncOffset
                        ? `+${manualSyncOffset.toFixed(2)}s`
                        : "Auto Phase-Lock"}
                    </span>
                  </div>
                  {useManualSyncOffset && (
                    <div className="flex items-center gap-3 pt-1">
                      <input
                        type="range"
                        min={0}
                        max={28}
                        step={0.05}
                        value={manualSyncOffset}
                        onChange={(e) =>
                          setManualSyncOffset(Number(e.target.value))
                        }
                        className="flex-1 accent-[#7DD3FC]"
                      />
                      <span className="font-mono-tech w-14 text-right text-[#F5F7FB]">
                        {manualSyncOffset.toFixed(2)}s
                      </span>
                    </div>
                  )}
                </div>
              )}

              {reprocessError && (
                <p className="text-xs text-[#FB7185]">{reprocessError}</p>
              )}
              {reprocessSuccess && (
                <p className="text-xs text-[#D9FF00]">{reprocessSuccess}</p>
              )}

              <button
                type="button"
                disabled={reprocessing}
                onClick={handleReprocess}
                className="liquid-cta inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold uppercase cursor-pointer disabled:opacity-50"
              >
                {reprocessing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Re-Rendering Master...
                  </>
                ) : (
                  <span>Apply &amp; Re-Render Reel</span>
                )}
              </button>
            </div>
          </details>

          {/* Collapsible Raw ClipJob JSON Contract */}
          <details className="glass-inset group p-4" open>
            <summary className="flex list-none items-center justify-between text-xs font-semibold uppercase tracking-[0.16em] text-[#9AA3B2] cursor-pointer">
              <span className="flex items-center gap-2 text-[#F5F7FB]">
                <Code2 className="h-4 w-4 text-[#7DD3FC]" />
                ClipJob JSON Record
              </span>
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3">
              <div className="mb-2 flex justify-end">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="glass-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold text-[#7DD3FC] hover:border-[#7DD3FC]/50 cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" /> Copy JSON
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-xl border border-white/10 bg-black/45 p-4 font-mono-tech text-[11px] leading-relaxed text-[#9AA3B2]">
                {contractJson}
              </pre>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
