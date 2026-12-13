"use client";

import { useState } from "react";
import { Download, Layers, X } from "lucide-react";
import type { SupercutRecord } from "@/lib/schema";
import { sanitizeMediaUrl } from "@/components/security/sanitize";

interface SupercutModalProps {
  supercut: SupercutRecord | null;
  onClose: () => void;
}

export function SupercutModal({ supercut, onClose }: SupercutModalProps) {
  const [measuredDuration, setMeasuredDuration] = useState<{
    id: string;
    sec: number;
  } | null>(null);

  if (!supercut) return null;

  const safeRenderedUrl = sanitizeMediaUrl(supercut.rendered_url) ?? undefined;

  const displayedDurationSec =
    measuredDuration && measuredDuration.id === supercut.supercut_id
      ? measuredDuration.sec
      : supercut.duration_sec;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Multi-Angle Supercut"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-covers-scene="mobile"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md"
    >
      <div className="glass-modal max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl p-6">
        <div className="flex items-center justify-between pb-4">
          <div className="flex items-center gap-2.5">
            <Layers className="h-4 w-4 text-[#7DD3FC]" />
            <div>
              <div className="text-[10px] font-semibold tracking-[0.2em] uppercase text-[#7DD3FC]">
                Official Multi-Angle Edit
              </div>
              <div className="text-base font-bold text-[#F5F7FB]">
                {supercut.artist} — {supercut.track_title}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="glass-pill rounded-full p-2 text-[#9AA3B2] hover:text-[#F5F7FB] transition-colors cursor-pointer"
            aria-label="Close Supercut Modal"
          >
            <X className="pointer-events-none h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col items-center gap-5">
          <div className="aspect-[9/16] w-full max-w-[320px] overflow-hidden rounded-2xl border border-white/14 bg-black">
            <video
              key={supercut.supercut_id}
              src={safeRenderedUrl}
              controls
              autoPlay
              playsInline
              loop
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) {
                  setMeasuredDuration({ id: supercut.supercut_id, sec: dur });
                }
              }}
              className="h-full w-full bg-black object-contain"
            />
          </div>

          <div className="flex w-full flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
            <div className="font-mono-tech text-xs text-[#9AA3B2]">
              {supercut.source_job_ids.length} fan angles •{" "}
              {displayedDurationSec.toFixed(1)}s HD
            </div>
            {safeRenderedUrl && (
              <a
                href={safeRenderedUrl}
                download={`${supercut.supercut_id}.mp4`}
                className="inline-flex items-center gap-2 rounded-full bg-[#F5F7FB] px-5 py-2.5 text-xs font-semibold text-[#090B10] hover:bg-white transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                Download Supercut MP4
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
