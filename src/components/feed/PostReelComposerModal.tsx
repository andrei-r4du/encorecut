"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Film, Loader2, Send, Sparkles, X } from "lucide-react";
import type { ClipJob } from "@/lib/schema";
import type {
  AudioModeBadge,
  EnrichedSocialPost,
  PublicSocialUser,
} from "@/lib/social/schema";
import { sanitizeMediaUrl } from "@/components/security/sanitize";

interface PostReelComposerModalProps {
  open: boolean;
  jobs: ClipJob[];
  initialJobId?: string | null;
  currentUser: PublicSocialUser | null;
  onClose: () => void;
  onPublished: (post: EnrichedSocialPost) => void;
  onGoToCapture?: () => void;
}

export function PostReelComposerModal({
  open,
  jobs,
  initialJobId,
  currentUser,
  onClose,
  onPublished,
  onGoToCapture,
}: PostReelComposerModalProps) {
  const readyJobs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          Boolean(j.outputs.rendered_reel_url) &&
          j.status !== "processing" &&
          j.status !== "failed" &&
          !j.meta?.rejected
      ),
    [jobs]
  );

  const [selectedJobId, setSelectedJobId] = useState<string>(
    () => initialJobId || readyJobs[0]?.job_id || ""
  );
  const [caption, setCaption] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [guestHandle, setGuestHandle] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset selected reel, draft fields, and stale errors whenever modal opens or closes
  useEffect(() => {
    if (open) {
      const preferred =
        initialJobId && readyJobs.some((j) => j.job_id === initialJobId)
          ? initialJobId
          : readyJobs[0]?.job_id || "";
      setSelectedJobId(preferred);
      setError(null);
      setPublishing(false);
    } else {
      setCaption("");
      setTagsText("");
      setGuestHandle("");
      setError(null);
      setPublishing(false);
    }
  }, [open, initialJobId, readyJobs]);

  if (!open) return null;

  const activeJob =
    readyJobs.find((j) => j.job_id === selectedJobId) ?? readyJobs[0] ?? null;

  const derivedBadge: AudioModeBadge =
    activeJob?.meta?.audio_mode === "eq_master" ? "RAW MIC" : "STUDIO MASTER";

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeJob) return;
    setPublishing(true);
    setError(null);
    try {
      const parsedTags = tagsText
        .split(/[,\s]+/)
        .map((t) => t.trim().replace(/^#+/, ""))
        .filter(Boolean)
        .slice(0, 8);

      const res = await fetch("/api/social/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: activeJob.job_id,
          caption: caption.trim(),
          tags: parsedTags.length > 0 ? parsedTags : undefined,
          audioModeBadge: derivedBadge,
          guestHandle: !currentUser && guestHandle.trim() ? guestHandle.trim() : undefined,
        }),
      });
      const data = (await res.json()) as {
        post?: EnrichedSocialPost;
        error?: string;
      };
      if (!res.ok || !data.post) {
        throw new Error(data.error || "Could not publish reel.");
      }
      setCaption("");
      setTagsText("");
      onPublished(data.post);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish reel.");
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-md sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Publish Reel to Pulse Feed"
    >
      <div
        className="max-h-[88dvh] w-full max-w-lg overflow-y-auto border-t border-white/15 bg-[#07070A]/96 px-6 pt-5 pb-7 text-[#F7F7F2] sm:rounded-3xl sm:border sm:border-white/15 sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase text-[#D9FF00]">
              PULSE FEED · PUBLISH REEL
            </div>
            <h2 className="mt-1 text-xl font-bold text-[#F7F7F2]">
              Share to Community Feed
            </h2>
            <p className="mt-0.5 text-xs text-[#9CA3AF]">
              Posting as{" "}
              <span className="font-mono-tech font-semibold text-[#00E5FF]">
                {currentUser ? `@${currentUser.handle}` : "Guest Creator"}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close post composer"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-white/12 text-[#9CA3AF] hover:border-white/30 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {readyJobs.length === 0 ? (
          <div className="mt-6 space-y-4 py-6 text-center">
            <Film className="mx-auto h-8 w-8 text-[#00E5FF]" />
            <p className="text-sm text-[#9CA3AF]">
              Render a reel in Capture &amp; Upload first to publish it to Pulse
              Feed.
            </p>
            {onGoToCapture && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoToCapture();
                }}
                className="liquid-cta px-5 py-2.5 text-xs font-bold uppercase cursor-pointer"
              >
                Open Capture &amp; Upload
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handlePublish} className="mt-5 space-y-4">
            {/* Live Mini 9:16 Video Preview Card (strictly object-contain on #000000) */}
            {activeJob && (
              <div className="flex items-center gap-3.5 rounded-2xl border border-white/12 bg-white/[0.025] p-3">
                <div className="relative aspect-[9/16] w-[76px] shrink-0 overflow-hidden rounded-xl border border-white/15 bg-black sm:w-[88px]">
                  <video
                    key={activeJob.job_id}
                    src={sanitizeMediaUrl(activeJob.outputs.rendered_reel_url) ?? undefined}
                    muted
                    loop
                    autoPlay
                    playsInline
                    preload="metadata"
                    aria-label={`Preview of ${activeJob.audio_match.artist} — ${activeJob.audio_match.track_title}`}
                    className="h-full w-full bg-black object-contain"
                  />
                  <span className="pointer-events-none absolute right-1 bottom-1 rounded bg-black/75 px-1.5 py-0.5 font-mono-tech text-[8px] font-bold tracking-[0.12em] uppercase text-[#D9FF00]">
                    9:16
                  </span>
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full border px-2 py-0.5 font-mono-tech text-[9px] font-bold tracking-[0.12em] uppercase ${
                        derivedBadge === "RAW MIC"
                          ? "border-[#FF4D1C]/60 bg-[#FF4D1C]/15 text-[#FFB39E]"
                          : "border-[#D9FF00]/55 bg-[#D9FF00]/12 text-[#D9FF00]"
                      }`}
                    >
                      {derivedBadge}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#00E5FF]/40 bg-[#00E5FF]/10 px-2 py-0.5 font-mono-tech text-[9px] font-bold tracking-[0.1em] uppercase text-[#00E5FF]">
                      <Sparkles className="h-2.5 w-2.5" />
                      <span>Viral {activeJob.video_analysis.viral_score}</span>
                    </span>
                  </div>
                  <div className="truncate text-sm font-bold text-[#F7F7F2]">
                    {activeJob.audio_match.artist} —{" "}
                    {activeJob.audio_match.track_title}
                  </div>
                  <div className="truncate font-mono-tech text-[10px] text-[#9CA3AF]">
                    {activeJob.meta?.stage_label ?? activeJob.fan.stage_qr} ·
                    Ready to publish
                  </div>
                </div>
              </div>
            )}

            {/* Reel Selector */}
            <div>
              <div className="font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                Select Rendered 9:16 Reel
              </div>
              <div className="mt-2 max-h-36 space-y-1.5 overflow-y-auto border-y border-white/10 py-2">
                {readyJobs.slice(0, 8).map((job) => {
                  const isSelected = activeJob?.job_id === job.job_id;
                  const modeBadge =
                    job.meta?.audio_mode === "eq_master"
                      ? "RAW MIC"
                      : "STUDIO MASTER";
                  return (
                    <button
                      key={job.job_id}
                      type="button"
                      onClick={() => {
                        setSelectedJobId(job.job_id);
                        if (error) setError(null);
                      }}
                      className={`flex w-full items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? "border-l-2 border-[#D9FF00] bg-[#D9FF00]/10"
                          : "border-l-2 border-transparent hover:bg-white/[0.04]"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-bold text-[#F7F7F2]">
                          {job.audio_match.artist} —{" "}
                          {job.audio_match.track_title}
                        </div>
                        <div className="font-mono-tech text-[10px] text-[#9CA3AF]">
                          {job.meta?.stage_label ?? job.fan.stage_qr} ·{" "}
                          {modeBadge}
                        </div>
                      </div>
                      {isSelected && (
                        <Check className="h-4 w-4 shrink-0 text-[#D9FF00]" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="composer-caption-input"
                  className="block font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]"
                >
                  Caption
                </label>
                <span className="font-mono-tech text-[9px] text-[#636878]">
                  {caption.length}/320
                </span>
              </div>
              <textarea
                id="composer-caption-input"
                rows={3}
                maxLength={320}
                value={caption}
                onChange={(e) => {
                  setCaption(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Front-row chorus hit different tonight..."
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-white/[0.03] px-3.5 py-2.5 text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:border-[#D9FF00] focus:outline-none sm:text-xs"
              />
            </div>

            <div>
              <label
                htmlFor="composer-tags-input"
                className="block font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]"
              >
                Tags (Optional)
              </label>
              <input
                id="composer-tags-input"
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="#mainstage #studiosync #frontrow"
                className="mt-1 w-full border-b border-white/20 bg-transparent py-2 font-mono-tech text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:border-[#00E5FF] focus:outline-none sm:text-xs"
              />
            </div>

            {!currentUser && (
              <div>
                <label
                  htmlFor="composer-guest-handle"
                  className="block font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]"
                >
                  Guest Creator Handle (Optional)
                </label>
                <input
                  id="composer-guest-handle"
                  type="text"
                  value={guestHandle}
                  onChange={(e) => setGuestHandle(e.target.value)}
                  placeholder="@frontrow_guest"
                  className="mt-1 w-full border-b border-white/20 bg-transparent py-2 font-mono-tech text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:border-[#00E5FF] focus:outline-none sm:text-xs"
                />
              </div>
            )}

            {error && (
              <div className="border-l-2 border-[#FF4D1C] bg-[#FF4D1C]/12 px-3 py-2 text-xs text-[#FFB39E]">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={publishing || !activeJob}
              className="liquid-cta flex w-full items-center justify-center gap-2 py-3 text-xs font-bold tracking-[0.2em] uppercase disabled:opacity-50 cursor-pointer"
            >
              {publishing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              <span>Publish to Pulse Feed</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
