"use client";

import { useState } from "react";
import { CheckCircle2, ShieldAlert, XCircle } from "lucide-react";
import type { ArtistSetting, ClipJob } from "@/lib/schema";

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
    <div className="space-y-6">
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
        <div className="mb-5">
          <div className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#7DD3FC]">
            Artist &amp; Label Controls
          </div>
          <h2 className="mt-1 text-xl font-bold text-[#F5F7FB]">
            Manual Approval Mode Per Artist
          </h2>
        </div>

        <div
          className={`grid grid-cols-1 gap-3 ${
            compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"
          }`}
        >
          {artists.map((art) => {
            const active = art.manual_review_required;
            const loading = busyArtist === art.artist;
            return (
              <div
                key={art.artist}
                className={`flex min-w-0 items-center justify-between gap-2 rounded-2xl border p-4 backdrop-blur-md transition-colors ${
                  active
                    ? "border-[#FB7185]/45 bg-[#FB7185]/10"
                    : "border-white/10 bg-white/[0.035]"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate text-base font-bold text-[#F5F7FB]">
                    {art.artist}
                  </div>
                  <div
                    className={`mt-0.5 text-xs font-medium ${
                      active ? "text-[#FB7185]" : "text-[#9AA3B2]"
                    }`}
                  >
                    {active ? "Manual Approval" : "Auto-Approve (≥70%)"}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={active}
                  disabled={loading}
                  onClick={() => handleArtistToggle(art)}
                  className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors cursor-pointer ${
                    active
                      ? "border-[#FB7185] bg-[#FB7185]"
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
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.2em] uppercase text-[#FB7185]">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              Rights &amp; Confidence Queue
            </div>
            <h2 className="mt-1 text-xl font-bold text-[#F5F7FB]">
              Clips Waiting for Sign-Off
            </h2>
          </div>
          <span className="glass-pill font-mono-tech shrink-0 rounded-full px-3.5 py-1 text-xs font-semibold text-[#F5F7FB]">
            {reviewQueue.length} pending
          </span>
        </div>

        {reviewQueue.length === 0 ? (
          <div className="glass-inset py-12 text-center text-sm text-[#9AA3B2]">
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
                className={`glass-inset flex min-w-0 flex-col gap-4 overflow-hidden p-4 ${
                  compact ? "sm:flex-row sm:gap-3.5" : "sm:flex-row"
                }`}
              >
                <div
                  className={`aspect-[9/16] w-full max-w-[180px] mx-auto shrink-0 overflow-hidden rounded-xl border border-white/10 bg-black sm:mx-0 sm:max-w-none ${
                    compact ? "sm:w-24" : "sm:w-32"
                  }`}
                >
                  {job.outputs.rendered_reel_url ? (
                    <video
                      src={job.outputs.rendered_reel_url}
                      controls
                      playsInline
                      preload="metadata"
                      className="h-full w-full bg-black object-contain"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-[#9AA3B2]">
                      No video
                    </div>
                  )}
                </div>

                <div className="flex min-w-0 flex-1 flex-col justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="min-w-0 break-words text-base font-bold text-[#F5F7FB]">
                        {job.audio_match.artist} — {job.audio_match.track_title}
                      </span>
                      <span className="font-mono-tech shrink-0 rounded-full bg-[#FB7185]/15 px-2.5 py-0.5 text-xs font-semibold text-[#FB7185]">
                        {Math.round(job.audio_match.confidence * 100)}% match
                      </span>
                    </div>
                    <p className="mt-1.5 break-words text-xs text-[#FBBF24]">
                      {job.meta?.review_reason ??
                        "Flagged by confidence or manual artist approval rule"}
                    </p>
                    <div className="mt-2 break-words font-mono-tech text-xs text-[#9AA3B2]">
                      {job.fan.contact.trim() || "Anonymous fan"} • Score{" "}
                      {job.video_analysis.viral_score}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyId === job.job_id}
                      onClick={() => handleAction(job.job_id, "approve")}
                      className={`liquid-cta inline-flex flex-1 items-center justify-center gap-1.5 rounded-full font-bold uppercase whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                        compact
                          ? "px-3 py-2 text-[11px]"
                          : "px-3.5 py-2.5 text-xs"
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      {compact ? "Approve" : "Approve & Publish"}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === job.job_id}
                      onClick={() => handleAction(job.job_id, "reject")}
                      className={`inline-flex items-center justify-center gap-1 rounded-full border border-[#FB7185]/45 font-semibold text-[#FB7185] hover:bg-[#FB7185] hover:text-[#090B10] whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors ${
                        compact
                          ? "px-2.5 py-2 text-[11px]"
                          : "px-3.5 py-2.5 text-xs"
                      }`}
                    >
                      <XCircle className="h-3.5 w-3.5 shrink-0" />
                      Reject
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspect(job)}
                      className={`glass-pill rounded-full font-medium text-[#9AA3B2] hover:text-[#F5F7FB] whitespace-nowrap cursor-pointer ${
                        compact
                          ? "px-2.5 py-2 text-[11px]"
                          : "px-3.5 py-2.5 text-xs"
                      }`}
                    >
                      Details
                    </button>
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
