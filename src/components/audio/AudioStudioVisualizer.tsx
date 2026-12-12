"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Pause, Play, Volume2 } from "lucide-react";

interface AudioStudioVisualizerProps {
  mode: "eq_master" | "replace";
  crowdBedPct: number;
  rawMediaUrl: string;
  studioPreviewUrl: string;
  artistLabel: string;
  trackLabel: string;
  /** True when a custom clip is loaded without a manually chosen catalog song */
  isCustomAutoDetect?: boolean;
  /** Fallback stage studio preview label shown transparently when isCustomAutoDetect is true */
  studioFallbackLabel?: string;
  /** Mutable ref updated at 60fps with ZERO React re-renders */
  energyRef?: React.MutableRefObject<number>;
}

interface RawWebAudioGraph {
  ctx: AudioContext;
  sourceEl: HTMLAudioElement;
  dryGain: GainNode;
  wetGain: GainNode;
  masterGain: GainNode;
  analyser: AnalyserNode;
  fftBins: Uint8Array<ArrayBuffer>;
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
  isCustomAutoDetect = false,
  studioFallbackLabel,
  energyRef,
}: AudioStudioVisualizerProps) {
  const [auditionSide, setAuditionSide] = useState<"processed" | "raw">(
    "processed"
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const rawAudioRef = useRef<HTMLAudioElement | null>(null);
  const studioAudioRef = useRef<HTMLAudioElement | null>(null);
  const webAudioRef = useRef<RawWebAudioGraph | null>(null);
  const barRefs = useRef<Array<SVGRectElement | null>>([]);
  const rafRef = useRef<number>(0);
  const startedOnceRef = useRef<boolean>(false);

  /**
   * Lazily initializes a real Web Audio API rescue chain on the local same-origin
   * raw clip <audio> element:
   *   45Hz highpass -> 310Hz -4.5dB peaking -> 4.5kHz -3.5dB peaking ->
   *   10kHz +2.5dB highshelf -> DynamicsCompressorNode -> AnalyserNode -> destination
   * Remote Deezer studio preview <audio> stays outside AudioContext so zero CORS errors occur.
   */
  const ensureWebAudioGraph = useCallback((): RawWebAudioGraph | null => {
    const rawEl = rawAudioRef.current;
    if (!rawEl || typeof window === "undefined") return null;

    if (webAudioRef.current && webAudioRef.current.sourceEl === rawEl) {
      if (webAudioRef.current.ctx.state === "suspended") {
        void webAudioRef.current.ctx.resume().catch(() => {});
      }
      return webAudioRef.current;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(rawEl);

      // Parallel Dry (Unprocessed Phone Mic) vs Wet (Live Rescue EQ + Compressor)
      const dryGain = ctx.createGain();
      const wetGain = ctx.createGain();
      const masterGain = ctx.createGain();

      // 45Hz highpass (remove stage sub-rumble & wind thumps)
      const hpf = ctx.createBiquadFilter();
      hpf.type = "highpass";
      hpf.frequency.value = 45;
      hpf.Q.value = 0.707;

      // 310Hz -4.5dB peaking (clear crowd boxiness / low-mid mud)
      const mudCut = ctx.createBiquadFilter();
      mudCut.type = "peaking";
      mudCut.frequency.value = 310;
      mudCut.Q.value = 1.4;
      mudCut.gain.value = -4.5;

      // 4.5kHz -3.5dB peaking (tame phone mic harshness & crowd screech)
      const clarityCut = ctx.createBiquadFilter();
      clarityCut.type = "peaking";
      clarityCut.frequency.value = 4500;
      clarityCut.Q.value = 1.8;
      clarityCut.gain.value = -3.5;

      // 10kHz +2.5dB highshelf (restore open concert air & presence)
      const airShelf = ctx.createBiquadFilter();
      airShelf.type = "highshelf";
      airShelf.frequency.value = 10000;
      airShelf.gain.value = 2.5;

      // Dynamics compressor for balanced broadcast-ready loudness
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.14;

      // Real FFT AnalyserNode driving the 28 spectrum <rect> refs at 60fps
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;
      const fftBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

      // Dry path
      source.connect(dryGain);
      dryGain.connect(masterGain);

      // Wet EQ rescue path
      source.connect(hpf);
      hpf.connect(mudCut);
      mudCut.connect(clarityCut);
      clarityCut.connect(airShelf);
      airShelf.connect(compressor);
      compressor.connect(wetGain);
      wetGain.connect(masterGain);

      masterGain.connect(analyser);
      analyser.connect(ctx.destination);

      const graph: RawWebAudioGraph = {
        ctx,
        sourceEl: rawEl,
        dryGain,
        wetGain,
        masterGain,
        analyser,
        fftBins,
      };
      webAudioRef.current = graph;
      return graph;
    } catch {
      return null;
    }
  }, []);

  const applyRouting = useCallback(
    (
      side: "processed" | "raw",
      activeMode: "eq_master" | "replace",
      bedPct: number
    ) => {
      const raw = rawAudioRef.current;
      const studio = studioAudioRef.current;
      const graph = webAudioRef.current;
      const now = graph ? graph.ctx.currentTime : 0;

      if (side === "raw") {
        if (raw) {
          raw.muted = false;
          raw.volume = 1.0;
        }
        if (studio) {
          studio.muted = true;
        }
        if (graph) {
          graph.dryGain.gain.setTargetAtTime(1.0, now, 0.02);
          graph.wetGain.gain.setTargetAtTime(0.0, now, 0.02);
          graph.masterGain.gain.setTargetAtTime(1.0, now, 0.02);
        }
      } else if (activeMode === "replace") {
        const bed = Math.max(0, Math.min(0.25, bedPct / 100));
        if (studio) {
          studio.muted = false;
          studio.volume = 1.0;
        }
        if (raw) {
          raw.muted = bed <= 0.005;
          // Apply crowd bed level inside Web Audio masterGain when graph is attached
          // so browsers where MediaElementAudioSourceNode ignores element.volume behave identically.
          raw.volume = graph ? 1.0 : bed;
        }
        if (graph) {
          graph.dryGain.gain.setTargetAtTime(0.0, now, 0.02);
          graph.wetGain.gain.setTargetAtTime(1.0, now, 0.02);
          graph.masterGain.gain.setTargetAtTime(
            bed <= 0.005 ? 0.0 : bed,
            now,
            0.02
          );
        }
      } else {
        // RESCUE & MASTER ORIGINAL — audible live Web Audio EQ + Compressor chain
        if (raw) {
          raw.muted = false;
          raw.volume = 1.0;
        }
        if (studio) {
          studio.muted = true;
        }
        if (graph) {
          graph.dryGain.gain.setTargetAtTime(0.0, now, 0.02);
          graph.wetGain.gain.setTargetAtTime(1.18, now, 0.02);
          graph.masterGain.gain.setTargetAtTime(1.0, now, 0.02);
        }
      }
    },
    []
  );

  // Pause audio elements and close AudioContext cleanly on unmount
  useEffect(() => {
    const rawEl = rawAudioRef.current;
    const studioEl = studioAudioRef.current;
    return () => {
      rawEl?.pause();
      studioEl?.pause();
      const graph = webAudioRef.current;
      webAudioRef.current = null;
      if (graph && graph.ctx.state !== "closed") {
        void graph.ctx.close().catch(() => {});
      }
    };
  }, []);

  // Reset & reload audition tracks cleanly when media source changes
  useEffect(() => {
    const raw = rawAudioRef.current;
    const studio = studioAudioRef.current;
    if (raw) {
      raw.pause();
      try {
        raw.currentTime = 0;
      } catch {
        // Metadata not loaded yet
      }
      raw.load();
    }
    if (studio) {
      studio.pause();
      try {
        studio.currentTime = 0;
      } catch {
        // Metadata not loaded yet
      }
      studio.load();
    }
    startedOnceRef.current = false;
    setIsPlaying(false);
    setIsLoadingAudio(false);
    setAudioNotice(null);
    if (energyRef) energyRef.current = 0;
  }, [rawMediaUrl, studioPreviewUrl, energyRef]);

  // Sync mute, volume, live Web Audio dry/wet EQ routing, and active playback on A/B or mode switch
  useEffect(() => {
    applyRouting(auditionSide, mode, crowdBedPct);
    if (!isPlaying) return;

    const raw = rawAudioRef.current;
    const studio = studioAudioRef.current;
    const needsStudio = auditionSide === "processed" && mode === "replace";
    const needsRaw =
      auditionSide === "raw" ||
      mode === "eq_master" ||
      (mode === "replace" && crowdBedPct > 0);

    if (needsStudio && studio && studio.paused) {
      studio.play().catch(() => {
        setAudioNotice(
          "Studio preview unavailable — try another track or Rescue & Master Original."
        );
      });
    }
    if (needsRaw && raw && raw.paused) {
      raw.play().catch(() => {});
    }
  }, [applyRouting, auditionSide, crowdBedPct, isPlaying, mode]);

  // 60fps direct SVG DOM updates via refs driven by real AnalyserNode FFT (ZERO React setState calls per frame)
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

      const graph = webAudioRef.current;
      const useRealRawFft =
        Boolean(graph) && (auditionSide === "raw" || mode === "eq_master");

      let fftTotal = 0;
      if (graph) {
        graph.analyser.getByteFrequencyData(graph.fftBins);
        for (let b = 0; b < graph.fftBins.length; b++) {
          fftTotal += graph.fftBins[b];
        }
      }

      const binCount = graph ? graph.fftBins.length : 128;
      let sum = 0;

      for (let i = 0; i < BAR_COUNT; i++) {
        const norm = i / (BAR_COUNT - 1);
        let val: number;

        if (useRealRawFft && graph && fftTotal > 0) {
          // Logarithmic bin mapping across 28 perceptual bands from real AnalyserNode FFT
          const lowBin = Math.min(
            binCount - 1,
            Math.floor(Math.pow(i / BAR_COUNT, 1.55) * (binCount * 0.78))
          );
          const highBin = Math.min(
            binCount - 1,
            Math.max(
              lowBin + 1,
              Math.floor(Math.pow((i + 1) / BAR_COUNT, 1.55) * (binCount * 0.78))
            )
          );
          let peak = 0;
          for (let b = lowBin; b <= highBin; b++) {
            const v = graph.fftBins[b];
            if (v > peak) peak = v;
          }
          val = Math.max(8, Math.min(96, (peak / 255) * 100));
        } else {
          // Studio un-CORS'd remote preview (or silent clip fallback)
          const crowdBoost =
            graph && fftTotal > 0
              ? (graph.fftBins[Math.min(binCount - 1, i * 2)] / 255) * 28
              : 0;
          const shape =
            auditionSide === "raw"
              ? norm < 0.28
                ? 1.18
                : 0.76
              : mode === "eq_master"
                ? norm < 0.12
                  ? 0.36
                  : 0.88
                : 0.84 + Math.sin(norm * Math.PI) * 0.28;
          const wave =
            0.48 +
            0.3 * Math.sin(phase * 1.4 + i * 0.55) +
            0.18 * Math.cos(phase * 2.3 - i * 0.37);
          val = Math.max(10, Math.min(96, wave * shape * 82 + crowdBoost));
        }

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
      setIsLoadingAudio(false);
      return;
    }

    setAudioNotice(null);
    setIsLoadingAudio(true);

    try {
      ensureWebAudioGraph();
      applyRouting(auditionSide, mode, crowdBedPct);

      // Jump to an energetic preview point only on initial start; resume smoothly after pause
      if (!startedOnceRef.current) {
        try {
          raw.currentTime =
            Number.isFinite(raw.duration) && raw.duration > 3.5 ? 2.0 : 0;
        } catch {
          // Ignore seek before metadata
        }
        try {
          studio.currentTime =
            Number.isFinite(studio.duration) && studio.duration > 6.0 ? 4.2 : 0;
        } catch {
          // Ignore seek before metadata
        }
        startedOnceRef.current = true;
      }

      const [rawRes, studioRes] = await Promise.allSettled([
        raw.play(),
        studio.play(),
      ]);

      const rawOk = rawRes.status === "fulfilled";
      const studioOk = studioRes.status === "fulfilled";
      const activeNeedsStudio =
        auditionSide === "processed" && mode === "replace";
      const activeOk = activeNeedsStudio ? studioOk : rawOk;

      if (!activeOk) {
        raw.pause();
        studio.pause();
        setIsPlaying(false);
        setAudioNotice(
          activeNeedsStudio
            ? "Studio preview unavailable right now — try searching another song or switch to Rescue & Master Original."
            : "No playable audio track detected in this video — try Replace With Studio Track."
        );
      } else {
        setIsPlaying(true);
      }
    } catch {
      setIsPlaying(false);
      setAudioNotice("Could not start audio playback. Click play to retry.");
    } finally {
      setIsLoadingAudio(false);
    }
  };

  const eqPath =
    auditionSide === "raw"
      ? "M 0 38 C 36 24, 68 20, 108 32 C 148 44, 184 48, 224 24 C 258 14, 286 44, 320 62"
      : mode === "eq_master"
        ? "M 0 88 C 22 84, 34 44, 62 44 C 92 44, 108 66, 134 64 C 162 62, 182 44, 212 46 C 238 48, 252 60, 274 44 C 292 34, 304 38, 320 42"
        : "M 0 58 C 30 40, 70 38, 120 42 C 172 46, 220 40, 270 36 C 296 34, 310 42, 320 50";

  const curveColor =
    auditionSide === "raw"
      ? "#FF4D1C"
      : mode === "eq_master"
        ? "#00E5FF"
        : "#D9FF00";

  return (
    <div
      className="space-y-3 border-y border-white/10 py-4"
      data-webaudio-eq={
        auditionSide === "processed" && mode === "eq_master"
          ? "active"
          : "bypass"
      }
    >
      {/* Local same-origin raw clip audio (wired to Web Audio EQ rescue chain + AnalyserNode) */}
      <audio
        ref={rawAudioRef}
        src={rawMediaUrl}
        crossOrigin="anonymous"
        loop
        preload="metadata"
      />
      {/* Remote Deezer studio preview kept un-CORS'd so zero CORS errors ever occur */}
      <audio
        ref={studioAudioRef}
        src={studioPreviewUrl}
        loop
        preload="metadata"
      />

      {/* Header + Instant A/B Listen Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            disabled={isLoadingAudio}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#D9FF00] text-[#07070A] transition-transform hover:scale-105 disabled:opacity-70 cursor-pointer"
            aria-label={isPlaying ? "Pause audio audition" : "Play audio audition"}
          >
            {isLoadingAudio ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : isPlaying ? (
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
                    ? "LIVE EQ RESCUE"
                    : `STUDIO + ${crowdBedPct}% CROWD`}
              </span>
            </div>
            <div className="truncate text-xs text-[#F7F7F2]/85">
              {isCustomAutoDetect &&
              mode === "replace" &&
              auditionSide === "processed"
                ? `Stage Preview: ${studioFallbackLabel ?? `${artistLabel} — ${trackLabel}`}`
                : `${artistLabel} — ${trackLabel}`}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1 border border-white/15 p-0.5 text-[10px] font-bold tracking-[0.12em] uppercase">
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

      {/* Interactive Visual EQ / Frequency Curve + Real AnalyserNode FFT Spectrum */}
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
                opacity={isPlaying ? 0.42 : 0.16}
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
              <circle cx="252" cy="54" r="3" fill="#00E5FF" />
              <circle cx="294" cy="37" r="3" fill="#00E5FF" />
            </>
          )}
        </svg>

        <div className="mt-1 flex items-center justify-between font-mono-tech text-[9px] uppercase text-[#636878]">
          <span>Sub-Bass</span>
          <span>Warmth</span>
          <span>Mids</span>
          <span>Clarity</span>
          <span>Air</span>
        </div>
      </div>

      <div className="space-y-1.5 font-mono-tech text-[10px] text-[#9CA3AF]">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Volume2 className="h-3 w-3 shrink-0 text-[#00E5FF]" />
            {auditionSide === "raw"
              ? "Unprocessed concert phone mic"
              : mode === "eq_master"
                ? "Removes crowd rumble & harshness · Balanced loudness"
                : isCustomAutoDetect
                  ? "Auto-detects your song on render · Search above to preview another track"
                  : crowdBedPct === 0
                    ? "Clean studio track · Pure master"
                    : `Clean studio track + ${crowdBedPct}% live crowd`}
          </span>
        </div>
        {audioNotice && (
          <div className="flex items-start gap-1.5 text-[10px] text-[#FFB39E]">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-[#FF4D1C]" />
            <span>{audioNotice}</span>
          </div>
        )}
      </div>
    </div>
  );
}
