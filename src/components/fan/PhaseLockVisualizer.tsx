"use client";

import { Check, Film, Music2, Sparkles } from "lucide-react";

interface PhaseLockVisualizerProps {
  elapsedSec: number;
  artistHint: string;
  trackHint: string;
  stageTag: string;
  syncOffsetSec: number;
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
}: PhaseLockVisualizerProps) {
  const stageIdx = elapsedSec < 2.2 ? 0 : elapsedSec < 4.8 ? 1 : 2;
  const phaseLocked = elapsedSec >= 2.2;

  const steps = [
    {
      label: "Syncing live clip with studio master",
      icon: Music2,
    },
    {
      label: "Selecting the peak stage highlight",
      icon: Sparkles,
    },
    {
      label: "Rendering vertical 9:16 master reel",
      icon: Film,
    },
  ];

  return (
    <div className="glass-panel mx-auto max-w-2xl p-6 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-medium tracking-[0.2em] uppercase text-[#7DD3FC]">
            {stageTag} • Audio Sync
          </div>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-[#F5F7FB]">
            {artistHint} — {trackHint}
          </h2>
        </div>
        <span className="glass-pill font-mono-tech rounded-full px-3 py-1 text-xs text-[#F5F7FB]">
          {elapsedSec.toFixed(1)}s
        </span>
      </div>

      {/* Liquid Glass Dual Waveform Visualizer */}
      <div className="glass-inset mt-6 p-4 sm:p-5">
        <div className="mb-2.5 flex items-center justify-between text-xs">
          <span className="font-medium text-[#9AA3B2]">Original Phone Mic</span>
          <span
            className={`font-mono-tech rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              phaseLocked
                ? "bg-[#7DD3FC]/15 text-[#7DD3FC]"
                : "bg-[#FBBF24]/15 text-[#FBBF24]"
            }`}
          >
            {phaseLocked
              ? `Synced +${syncOffsetSec.toFixed(2)}s`
              : "Aligning audio..."}
          </span>
        </div>

        <div className="relative h-11 overflow-hidden rounded-xl bg-black/45 px-2 py-1.5">
          <div className="phase-lock-anim flex h-full items-end justify-between gap-1">
            {RAW_BARS.map((h, i) => (
              <div
                key={`raw-${i}`}
                style={{
                  height: `${h}%`,
                  animationDelay: `${(i % 7) * 80}ms`,
                }}
                className="vu-bar flex-1 rounded-t-sm bg-[#FB7185]/70"
              />
            ))}
          </div>
          <div className="pointer-events-none absolute inset-y-0 left-[38%] w-0.5 bg-[#7DD3FC]" />
        </div>

        <div className="mt-4 mb-2 flex items-center justify-between text-xs">
          <span className="font-medium text-[#F5F7FB]">Studio Master Track</span>
          <span className="font-mono-tech text-[11px] text-[#9AA3B2]">
            1080×1920 HD
          </span>
        </div>

        <div className="relative h-11 overflow-hidden rounded-xl bg-black/45 px-2 py-1.5">
          <div className="flex h-full items-end justify-between gap-1">
            {STUDIO_BARS.map((h, i) => (
              <div
                key={`st-${i}`}
                style={{
                  height: `${h}%`,
                  animationDelay: `${(i % 5) * 110}ms`,
                }}
                className="vu-bar flex-1 rounded-t-sm bg-[#7DD3FC]/85"
              />
            ))}
          </div>
          <div className="pointer-events-none absolute inset-y-0 left-[38%] w-0.5 bg-[#7DD3FC]" />
        </div>
      </div>

      {/* Step Milestones */}
      <div className="mt-6 space-y-2.5">
        {steps.map((step, idx) => {
          const Icon = step.icon;
          const done = idx < stageIdx;
          const active = idx === stageIdx;
          return (
            <div
              key={step.label}
              className={`flex items-center justify-between rounded-2xl border px-4 py-3 transition-colors ${
                active
                  ? "border-[#7DD3FC]/50 bg-[#7DD3FC]/10"
                  : done
                    ? "border-white/14 bg-white/[0.05]"
                    : "border-white/[0.07] bg-white/[0.02]"
              }`}
            >
              <div className="flex items-center gap-3">
                {done ? (
                  <Check className="h-4 w-4 text-[#7DD3FC]" />
                ) : (
                  <Icon
                    className={`h-4 w-4 ${
                      active ? "text-[#F5F7FB]" : "text-[#667085]"
                    }`}
                  />
                )}
                <span
                  className={`text-sm font-medium ${
                    active || done ? "text-[#F5F7FB]" : "text-[#667085]"
                  }`}
                >
                  {step.label}
                </span>
              </div>
              <span
                className={`font-mono-tech text-[11px] font-semibold uppercase ${
                  done
                    ? "text-[#7DD3FC]"
                    : active
                      ? "text-[#FBBF24]"
                      : "text-[#667085]"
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
