"use client";

import { useState } from "react";
import { CheckCircle2, ShieldAlert, XCircle } from "lucide-react";
import type { ArtistSetting, ClipJob } from "@/lib/schema";
import { sanitizeMediaUrl } from "@/components/security/sanitize";

interface RightsQueueTabProps {
  jobs: ClipJob[];
  artists: ArtistSetting[];
  onToggleArtistReview: (artist: string, nextVal: boolean) => Promise<void>;
  onModerationAction: (
    jobId: string,
    action: "approve" | "reject"
  ) => Promise<void>;
  onInspect: (job: ClipJob) => void;
  compact?: boolean;
}

export function RightsQueueTab({
  jobs,
  artists,
  onToggleArtistReview,
  onModerationAction,
  onInspect,
  compact = false,
}: RightsQueueTabProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyArtist, setBusyArtist] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const reviewQueue = jobs.filter(
    (j) =>
      !j.meta?.rejected &&
      j.status !== "processing" &&
      j.status !== "failed" &&
      (j.status === "needs_review" ||
        j.outputs.artist_approval === "pending_review")
  );

  const handleArtistToggle = async (artist: ArtistSetting) => {
    setBusyArtist(artist.artist);
    setActionError(null);
    try {
      await onToggleArtistReview(artist.artist, !artist.manual_review_required);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to update artist approval rule."
      );
    } finally {
      setBusyArtist(null);
    }
  };

  const handleAction = async (jobId: string, action: "approve" | "reject") => {
    setBusyId(jobId);
    setActionError(null);
    try {
      await onModerationAction(jobId, action);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to update clip moderation state."
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={compact ? "space-y-5" : "space-y-8"}>
      {actionError && (
        <div
          role="alert"
          className="rounded-2xl border border-[#FB7185]/45 bg-[#FB7185]/12 px-4 py-2.5 text-xs text-[#FDA4AF]"
        >
          {actionError}
        </div>
      )}
      {/* Artist Approval Rules */}
      <section className={`glass-panel ${compact ? "p-4 sm:p-5" : "p-6"}`}>
        <div className={compact ? "mb-3.5" : "mb-5"}>
          <div className="font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#00E5FF]">
            Artist &amp; Label Controls
          </div>
          <h2
            className={`mt-1 font-bold text-[#F7F7F2] ${compact ? "text-base" : "text-xl"}`}
          >
            Manual Approval Mode Per Artist
          </h2>
        </div>

        <div
          className={`grid grid-cols-1 gap-2.5 ${
            compact ? "" : "sm:grid-cols-2 lg:grid-cols-4"
          }`}
        >
          {artists.map((art) => {
            const active = art.manual_review_required;
            const loading = busyArtist === art.artist;
            return (
              <div
                key={art.artist}
                className={`flex min-w-0 items-center justify-between gap-3 rounded-2xl border px-3.5 py-3 backdrop-blur-md transition-colors ${
                  active
                    ? "border-[#FF4D1C]/50 bg-[#FF4D1C]/10"
                    : "border-white/10 bg-white/[0.035]"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-[#F7F7F2]">
                    {art.artist}
                  </div>
                  <div
                    className={`mt-0.5 text-[11px] font-medium ${
                      active ? "text-[#FF4D1C]" : "text-[#9CA3AF]"
                    }`}
                  >
                    {active ? "Manual Approval Required" : "Auto-Approve (≥70%)"}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={active}
                  disabled={loading}
                  onClick={() => handleArtistToggle(art)}
                  className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors cursor-pointer ${
                    active
                      ? "border-[#FF4D1C] bg-[#FF4D1C]"
                      : "border-white/20 bg-white/10"
                  }`}
                  aria-label={`Toggle manual review for ${art.artist}`}
                >
                  <span
                    className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                      active ? "translate-x-[22px]" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Pending Approvals */}
      <section className={`glass-panel ${compact ? "p-4 sm:p-5" : "p-6"}`}>
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${compact ? "mb-3.5" : "mb-5"}`}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#FF4D1C]">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>Rights &amp; Confidence Queue</span>
            </div>
            <h2
              className={`mt-1 font-bold text-[#F7F7F2] ${compact ? "text-base" : "text-xl"}`}
            >
              Clips Waiting for Sign-Off
            </h2>
          </div>
          <span className="glass-pill shrink-0 font-mono-tech rounded-full px-3 py-1 text-[11px] font-semibold text-[#F7F7F2]">
            {reviewQueue.length} pending
          </span>
        </div>

        {reviewQueue.length === 0 ? (
          <div className="glass-inset py-10 px-4 text-center text-xs text-[#9CA3AF]">
            All queued clips are cleared. Toggle an artist switch above to route
            new renders here for manual approval.
          </div>
        ) : (
          <div
            className={
              compact
                ? "grid grid-cols-1 gap-4"
                : "grid grid-cols-1 gap-5 lg:grid-cols-2"
            }
          >
            {reviewQueue.map((job) => (
              <div
                key={job.job_id}
                className={`glass-inset flex min-w-0 flex-col gap-3.5 overflow-hidden p-3.5 sm:flex-row sm:items-start`}
              >
                {/* 9:16 Video Thumbnail pinned to natural aspect ratio (self-start prevents vertical black-bar stretch) */}
                <div
                  className={`mx-auto aspect-[9/16] w-full max-w-[170px] shrink-0 self-start overflow-hidden rounded-xl border border-white/12 bg-black sm:mx-0 sm:max-w-none ${
                    compact ? "sm:w-28" : "sm:w-32"
                  }`}
                >
                  {sanitizeMediaUrl(job.outputs.rendered_reel_url) ? (
                    <video
                      src={sanitizeMediaUrl(job.outputs.rendered_reel_url)!}
                      controls
                      playsInline
                      preload="metadata"
                      className="h-full w-full bg-black object-contain"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-[11px] text-[#9CA3AF]">
                      No video
                    </div>
                  )}
                </div>

                {/* Metadata + Clean Stacked Action Controls */}
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="break-words text-sm font-bold leading-snug text-[#F7F7F2]">
                      {job.audio_match.artist} — {job.audio_match.track_title}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono-tech shrink-0 rounded-full bg-[#FF4D1C]/18 px-2.5 py-0.5 text-[10px] font-bold text-[#FF4D1C]">
                        {Math.round(job.audio_match.confidence * 100)}% match
                      </span>
                      <span
                        title="AI Viral Score (0–100): predicts clip energy & organic shareability"
                        className="font-mono-tech shrink-0 rounded-full bg-[#D9FF00]/15 px-2.5 py-0.5 text-[10px] font-bold text-[#D9FF00]"
                      >
                        Viral {job.video_analysis.viral_score}/100
                      </span>
                    </div>

                    <p className="break-words text-[11px] leading-relaxed text-[#FBBF24]">
                      {job.meta?.review_reason ??
                        "Flagged by confidence or manual artist approval rule"}
                    </p>

                    <div className="truncate font-mono-tech text-[11px] text-[#9CA3AF]">
                      {job.fan.contact.trim() || "Anonymous fan"}
                    </div>
                  </div>

                  <div className="space-y-2 pt-0.5">
                    <button
                      type="button"
                      disabled={busyId === job.job_id}
                      onClick={() => handleAction(job.job_id, "approve")}
                      className="liquid-cta inline-flex w-full items-center justify-center gap-1.5 rounded-full px-3.5 py-2 text-[11px] font-bold tracking-wider uppercase whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>Approve &amp; Publish</span>
                    </button>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={busyId === job.job_id}
                        onClick={() => handleAction(job.job_id, "reject")}
                        className="inline-flex items-center justify-center gap-1 rounded-full border border-[#FF4D1C]/50 px-3 py-1.5 text-[11px] font-semibold text-[#FF4D1C] hover:bg-[#FF4D1C] hover:text-[#07070A] cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        <XCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onInspect(job)}
                        className="glass-pill rounded-full px-3 py-1.5 text-center text-[11px] font-medium text-[#9CA3AF] hover:text-[#F7F7F2] cursor-pointer"
                      >
                        Details
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
