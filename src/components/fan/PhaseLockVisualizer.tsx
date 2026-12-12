"use client";

import { Award, Check, Film, Music2, Sparkles } from "lucide-react";
import type { ClipJob } from "@/lib/schema";

interface PhaseLockVisualizerProps {
  elapsedSec: number;
  artistHint: string;
  trackHint: string;
  stageTag: string;
  syncOffsetSec: number;
  /** Live SSE-streamed ClipJob from /api/events/stream?v=2 showing real stage milestones */
  liveJob?: ClipJob | null;
}

const RAW_BARS = [
  84, 96, 72, 100, 90, 62, 95, 98, 80, 68, 92, 98, 78, 88, 96, 74, 86, 98, 92,
  66, 94, 84, 96, 76,
];
const STUDIO_BARS = [
  44, 68, 52, 84, 48, 62, 78, 56, 46, 72, 64, 88, 52, 64, 76, 48, 58, 82, 54,
  68, 74, 50, 80, 58,
];

export function PhaseLockVisualizer({
  elapsedSec,
  artistHint,
  trackHint,
  stageTag,
  syncOffsetSec,
  liveJob,
}: PhaseLockVisualizerProps) {
  const pipelineStage = liveJob?.meta?.pipeline_stage;

  // Prefer genuine SSE pipeline milestones over elapsed-time estimation
  let stageIdx = elapsedSec < 1.8 ? 0 : elapsedSec < 4.0 ? 1 : 2;
  if (pipelineStage === "stage_1_2_parallel_ai") {
    stageIdx = 0;
  } else if (pipelineStage === "stage_3_ffmpeg_compositor") {
    stageIdx = 2;
  } else if (pipelineStage === "done" || liveJob?.status === "completed") {
    stageIdx = 3;
  }

  const aiAnalysisComplete = stageIdx >= 2;
  const resolvedArtist =
    (aiAnalysisComplete && liveJob?.audio_match.artist) || artistHint;
  const resolvedTrack =
    (aiAnalysisComplete && liveJob?.audio_match.track_title) || trackHint;
  // sync_offset_sec === 0 is a legal, meaningful value (schema z.number().min(0)):
  // a perfect lock at offset 0 must not fall through to the estimated syncOffsetSec.
  const resolvedOffset =
    aiAnalysisComplete && liveJob?.audio_match.sync_offset_sec !== undefined
      ? liveJob.audio_match.sync_offset_sec
      : syncOffsetSec;
  const resolvedViral =
    aiAnalysisComplete && liveJob?.video_analysis.viral_score
      ? liveJob.video_analysis.viral_score
      : null;
  const resolvedConfidence =
    aiAnalysisComplete && liveJob?.audio_match.confidence
      ? Math.round(liveJob.audio_match.confidence * 100)
      : null;
  const resolvedSponsors =
    aiAnalysisComplete && liveJob?.video_analysis.detected_sponsors?.length
      ? liveJob.video_analysis.detected_sponsors
      : [];

  const steps = [
    {
      label: "Stage 1 · Track ID & Deezer 30s studio lock",
      icon: Music2,
      detail: resolvedConfidence
        ? `${resolvedConfidence}% match · +${resolvedOffset.toFixed(1)}s`
        : undefined,
    },
    {
      label: "Stage 2 · Drop peak, viral score & sponsor audit",
      icon: Sparkles,
      detail: resolvedViral ? `Viral ${resolvedViral}/100` : undefined,
    },
    {
      label: "Stage 3 · Satori safe-zone PNGs & FFmpeg 9:16 master",
      icon: Film,
      detail: pipelineStage === "stage_3_ffmpeg_compositor" ? "Encoding H.264" : undefined,
    },
  ];

  return (
    <div className="glass-panel mx-auto max-w-2xl p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#00E5FF]">
            {stageTag} • {liveJob ? `LIVE SSE · ${liveJob.job_id}` : "AUDIO SYNC"}
          </div>
          <h2 className="mt-1 truncate text-xl font-bold tracking-tight text-[#F7F7F2]">
            {resolvedArtist} — {resolvedTrack}
          </h2>
        </div>
        <span className="glass-pill font-mono-tech rounded-full px-3 py-1 text-xs font-bold text-[#D9FF00]">
          {elapsedSec.toFixed(1)}s
        </span>
      </div>

      {/* Live Dual Waveform Phase-Lock Visualizer */}
      <div className="glass-inset mt-4 p-4">
        <div className="mb-2 flex items-center justify-between text-xs">
          <span className="font-medium text-[#9CA3AF]">Original Phone Mic</span>
          <span
            className={`font-mono-tech rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              aiAnalysisComplete
                ? "bg-[#D9FF00]/15 text-[#D9FF00]"
                : "bg-[#FF4D1C]/15 text-[#FF4D1C]"
            }`}
          >
            {aiAnalysisComplete
              ? `Locked +${resolvedOffset.toFixed(2)}s`
              : "Aligning phase..."}
          </span>
        </div>

        <div className="relative h-10 overflow-hidden rounded-xl bg-black/45 px-2 py-1.5">
          <div className="phase-lock-anim flex h-full items-end justify-between gap-1">
            {RAW_BARS.map((h, i) => (
              <div
                key={`raw-${i}`}
                style={{
                  height: `${h}%`,
                  animationDelay: `${(i % 7) * 80}ms`,
                }}
                className="vu-bar flex-1 rounded-t-sm bg-[#FF4D1C]/75"
              />
            ))}
          </div>
          <div className="pointer-events-none absolute inset-y-0 left-[38%] w-0.5 bg-[#00E5FF]" />
        </div>

        <div className="mt-3.5 mb-2 flex items-center justify-between text-xs">
          <span className="font-medium text-[#F7F7F2]">Studio Master Track</span>
          <span className="font-mono-tech text-[11px] text-[#9CA3AF]">
            1080×1920 • -14 LUFS
          </span>
        </div>

        <div className="relative h-10 overflow-hidden rounded-xl bg-black/45 px-2 py-1.5">
          <div className="flex h-full items-end justify-between gap-1">
            {STUDIO_BARS.map((h, i) => (
              <div
                key={`st-${i}`}
                style={{
                  height: `${h}%`,
                  animationDelay: `${(i % 5) * 110}ms`,
                }}
                className="vu-bar flex-1 rounded-t-sm bg-[#00E5FF]/85"
              />
            ))}
          </div>
          <div className="pointer-events-none absolute inset-y-0 left-[38%] w-0.5 bg-[#D9FF00]" />
        </div>
      </div>

      {/* Live Discovered Telemetry Banner once Stage 1+2 complete */}
      {resolvedSponsors.length > 0 && (
        <div className="mt-3.5 flex flex-wrap items-center gap-1.5 rounded-xl border border-[#D9FF00]/30 bg-[#D9FF00]/[0.06] px-3 py-2">
          <Award className="h-3.5 w-3.5 shrink-0 text-[#D9FF00]" />
          <span className="font-mono-tech text-[10px] font-bold uppercase text-[#D9FF00]">
            Sponsors Spotted:
          </span>
          {resolvedSponsors.map((sp, i) => (
            <span
              key={`${sp.brand}-${i}`}
              className="rounded-full bg-black/50 px-2 py-0.5 font-mono-tech text-[10px] text-[#F7F7F2]"
            >
              {sp.brand} ({sp.visible_sec}s)
            </span>
          ))}
        </div>
      )}

      {/* Real-Time Pipeline Milestones */}
      <div className="mt-4 space-y-2">
        {steps.map((step, idx) => {
          const Icon = step.icon;
          const done = idx < stageIdx;
          const active = idx === stageIdx;
          return (
            <div
              key={step.label}
              className={`flex items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 transition-colors ${
                active
                  ? "border-[#00E5FF]/55 bg-[#00E5FF]/10"
                  : done
                    ? "border-[#D9FF00]/30 bg-[#D9FF00]/[0.05]"
                    : "border-white/[0.07] bg-white/[0.02]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                {done ? (
                  <Check className="h-4 w-4 shrink-0 text-[#D9FF00]" />
                ) : (
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active ? "text-[#00E5FF]" : "text-[#636878]"
                    }`}
                  />
                )}
                <div className="min-w-0">
                  <div
                    className={`truncate text-xs font-medium ${
                      active || done ? "text-[#F7F7F2]" : "text-[#636878]"
                    }`}
                  >
                    {step.label}
                  </div>
                  {step.detail && (
                    <div className="font-mono-tech text-[10px] text-[#D9FF00]">
                      {step.detail}
                    </div>
                  )}
                </div>
              </div>
              <span
                className={`shrink-0 font-mono-tech text-[10px] font-bold uppercase ${
                  done
                    ? "text-[#D9FF00]"
                    : active
                      ? "text-[#00E5FF]"
                      : "text-[#636878]"
                }`}
              >
                {done ? "Done" : active ? "Live" : "Next"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
