"use client";

import { useEffect, useRef, useState } from "react";
import { Pause, Play, Volume2 } from "lucide-react";

interface AudioStudioVisualizerProps {
  mode: "eq_master" | "replace";
  crowdBedPct: number;
  rawMediaUrl: string;
  studioPreviewUrl: string;
  artistLabel: string;
  trackLabel: string;
  /** Mutable ref updated at 60fps with ZERO React re-renders */
  energyRef?: React.MutableRefObject<number>;
}

const BAR_COUNT = 28;
const INITIAL_BARS = Array.from({ length: BAR_COUNT }, (_, i) =>
  Math.round(18 + Math.sin(i * 0.45) * 12 + (i % 3) * 4)
);

export function AudioStudioVisualizer({
  mode,
  crowdBedPct,
  rawMediaUrl,
  studioPreviewUrl,
  artistLabel,
  trackLabel,
  energyRef,
}: AudioStudioVisualizerProps) {
  const [auditionSide, setAuditionSide] = useState<"processed" | "raw">(
    "processed"
  );
  const [isPlaying, setIsPlaying] = useState(false);

  const rawAudioRef = useRef<HTMLAudioElement | null>(null);
  const studioAudioRef = useRef<HTMLAudioElement | null>(null);
  const barRefs = useRef<Array<SVGRectElement | null>>([]);
  const rafRef = useRef<number>(0);

  // Stop audition cleanly on unmount or when media source changes
  useEffect(() => {
    const raw = rawAudioRef.current;
    const studio = studioAudioRef.current;
    if (raw) raw.pause();
    if (studio) studio.pause();
    setIsPlaying(false);
    if (energyRef) energyRef.current = 0;
  }, [rawMediaUrl, studioPreviewUrl, energyRef]);

  // Sync mute & volume state on A/B switch or mode switch
  useEffect(() => {
    const raw = rawAudioRef.current;
    const studio = studioAudioRef.current;
    if (!raw || !studio) return;

    if (auditionSide === "raw") {
      raw.muted = false;
      raw.volume = 1.0;
      studio.muted = true;
    } else if (mode === "replace") {
      studio.muted = false;
      studio.volume = 1.0;
      const bed = Math.max(0, Math.min(0.25, crowdBedPct / 100));
      raw.muted = bed <= 0.005;
      raw.volume = bed;
    } else {
      raw.muted = false;
      raw.volume = 0.92;
      studio.muted = true;
    }
  }, [auditionSide, crowdBedPct, mode]);

  // 60fps direct SVG DOM updates via refs (ZERO React setState calls per frame)
  useEffect(() => {
    if (!isPlaying) {
      cancelAnimationFrame(rafRef.current);
      if (energyRef) energyRef.current = 0;
      for (let i = 0; i < BAR_COUNT; i++) {
        const rect = barRefs.current[i];
        if (!rect) continue;
        const h = (INITIAL_BARS[i] / 100) * 68;
        rect.setAttribute("y", (94 - h).toFixed(1));
        rect.setAttribute("height", h.toFixed(1));
      }
      return;
    }

    let phase = 0;
    let pausedByTab = false;

    const tick = () => {
      if (pausedByTab) return;
      phase += 0.12;
      let sum = 0;
      for (let i = 0; i < BAR_COUNT; i++) {
        const norm = i / (BAR_COUNT - 1);
        let shape = 1.0;
        if (auditionSide === "raw") {
          shape =
            norm < 0.28
              ? 1.25
              : norm > 0.62 && norm < 0.8
                ? 1.18
                : 0.72;
        } else if (mode === "eq_master") {
          shape =
            norm < 0.1
              ? 0.35
              : norm > 0.22 && norm < 0.36
                ? 0.62
                : norm > 0.65 && norm < 0.82
                  ? 0.72
                  : 0.95;
        } else {
          shape = 0.85 + Math.sin(norm * Math.PI) * 0.28;
        }
        const wave =
          0.5 +
          0.32 * Math.sin(phase * 1.4 + i * 0.55) +
          0.18 * Math.cos(phase * 2.3 - i * 0.37);
        const val = Math.max(10, Math.min(96, wave * shape * 86));
        sum += val;

        const rect = barRefs.current[i];
        if (rect) {
          const h = (val / 100) * 68;
          rect.setAttribute("y", (94 - h).toFixed(1));
          rect.setAttribute("height", h.toFixed(1));
        }
      }
      if (energyRef) {
        energyRef.current = Math.min(1, sum / (BAR_COUNT * 85));
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        pausedByTab = true;
        cancelAnimationFrame(rafRef.current);
      } else if (pausedByTab) {
        pausedByTab = false;
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      pausedByTab = true;
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(rafRef.current);
      if (energyRef) energyRef.current = 0;
    };
  }, [auditionSide, energyRef, isPlaying, mode]);

  const togglePlay = async () => {
    const raw = rawAudioRef.current;
    const studio = studioAudioRef.current;
    if (!raw || !studio) return;

    if (isPlaying) {
      raw.pause();
      studio.pause();
      setIsPlaying(false);
      return;
    }

    try {
      raw.currentTime = 2.0;
      studio.currentTime = 4.2;
      await Promise.allSettled([raw.play(), studio.play()]);
      setIsPlaying(true);
    } catch {
      setIsPlaying(false);
    }
  };

  const eqPath =
    auditionSide === "raw"
      ? "M 0 38 C 36 24, 68 20, 108 32 C 148 44, 184 48, 224 24 C 258 14, 286 44, 320 62"
      : mode === "eq_master"
        ? "M 0 88 C 22 84, 34 44, 62 44 C 92 44, 108 66, 134 64 C 162 62, 182 44, 212 46 C 238 48, 252 60, 274 50 C 292 42, 304 54, 320 82"
        : "M 0 58 C 30 40, 70 38, 120 42 C 172 46, 220 40, 270 36 C 296 34, 310 42, 320 50";

  const curveColor =
    auditionSide === "raw"
      ? "#FF4D1C"
      : mode === "eq_master"
        ? "#00E5FF"
        : "#D9FF00";

  return (
    <div className="space-y-3 border-y border-white/10 py-4">
      <audio ref={rawAudioRef} src={rawMediaUrl} loop preload="none" />
      <audio ref={studioAudioRef} src={studioPreviewUrl} loop preload="none" />

      {/* Header + Instant A/B Listen Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#D9FF00] text-[#07070A] transition-transform hover:scale-105 cursor-pointer"
            aria-label={isPlaying ? "Pause audio audition" : "Play audio audition"}
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5" />
            )}
          </button>
          <div className="min-w-0">
            <div className="font-mono-tech text-[10px] font-bold tracking-[0.18em] uppercase text-[#9CA3AF]">
              A/B LISTEN •{" "}
              <span style={{ color: curveColor }}>
                {auditionSide === "raw"
                  ? "RAW PHONE MIC"
                  : mode === "eq_master"
                    ? "EQ RESCUED"
                    : `STUDIO + ${crowdBedPct}% CROWD`}
              </span>
            </div>
            <div className="truncate text-xs text-[#F7F7F2]/85">
              {artistLabel} — {trackLabel}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 border border-white/15 p-0.5 text-[10px] font-bold tracking-[0.12em] uppercase">
          <button
            type="button"
            onClick={() => setAuditionSide("raw")}
            className={`px-2.5 py-1 transition-colors cursor-pointer ${
              auditionSide === "raw"
                ? "bg-[#FF4D1C] text-[#07070A]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            RAW MIC
          </button>
          <button
            type="button"
            onClick={() => setAuditionSide("processed")}
            className={`px-2.5 py-1 transition-colors cursor-pointer ${
              auditionSide === "processed"
                ? "bg-[#D9FF00] text-[#07070A]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            PROCESSED
          </button>
        </div>
      </div>

      {/* Interactive Visual EQ / Frequency Curve + Direct-Ref Live Spectrum */}
      <div className="relative overflow-hidden bg-black/45 px-3 pt-3 pb-2">
        <svg
          viewBox="0 0 320 96"
          className="h-24 w-full"
          aria-label="Live EQ frequency curve and spectrum visualizer"
        >
          <defs>
            <linearGradient id="eqFillGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={curveColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={curveColor} stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {[40, 104, 168, 232, 286].map((x) => (
            <line
              key={x}
              x1={x}
              y1={0}
              x2={x}
              y2={96}
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1"
            />
          ))}
          <line
            x1={0}
            y1={48}
            x2={320}
            y2={48}
            stroke="rgba(255,255,255,0.1)"
            strokeDasharray="3 3"
            strokeWidth="1"
          />

          {INITIAL_BARS.map((val, i) => {
            const x = 6 + i * 11.1;
            const h = (val / 100) * 68;
            return (
              <rect
                key={i}
                ref={(el) => {
                  barRefs.current[i] = el;
                }}
                x={x}
                y={94 - h}
                width="5.5"
                height={h}
                rx="1.5"
                fill={curveColor}
                opacity={isPlaying ? 0.36 : 0.16}
              />
            );
          })}

          <path d={`${eqPath} L 320 96 L 0 96 Z`} fill="url(#eqFillGrad)" />
          <path
            d={eqPath}
            fill="none"
            stroke={curveColor}
            strokeWidth="2"
            strokeLinecap="round"
          />

          {auditionSide === "processed" && mode === "eq_master" && (
            <>
              <circle cx="34" cy="44" r="3" fill="#00E5FF" />
              <circle cx="134" cy="64" r="3" fill="#00E5FF" />
              <circle cx="252" cy="57" r="3" fill="#00E5FF" />
            </>
          )}
        </svg>

        <div className="mt-1 flex items-center justify-between font-mono-tech text-[9px] uppercase text-[#636878]">
          <span>45Hz HPF</span>
          <span>310Hz MUD</span>
          <span>1kHz</span>
          <span>4.5kHz DE-ESS</span>
          <span>16.5kHz</span>
        </div>
      </div>

      <div className="flex items-center justify-between font-mono-tech text-[10px] text-[#9CA3AF]">
        <span className="inline-flex items-center gap-1.5">
          <Volume2 className="h-3 w-3 text-[#00E5FF]" />
          {auditionSide === "raw"
            ? "Unprocessed concert crowd mic"
            : mode === "eq_master"
              ? "HPF 45Hz · EQ Cut 310Hz/4.5kHz · -14 LUFS Limiter"
              : `Studio 30s Master + ${crowdBedPct}% Crowd Ambience (normalize=0)`}
        </span>
      </div>
    </div>
  );
}
