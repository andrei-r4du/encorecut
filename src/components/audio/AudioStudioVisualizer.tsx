"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Pause, Play, Volume2 } from "lucide-react";
import { sanitizeMediaUrl } from "@/components/security/sanitize";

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

interface RawDspRig {
  ctx: AudioContext;
  sourceEl: HTMLAudioElement;
  analyser: AnalyserNode;
  bins: Uint8Array<ArrayBuffer>;
  rawBypassGain: GainNode;
  eqProcessedGain: GainNode;
  studioGain?: GainNode;
  studioAttachedEl?: HTMLAudioElement;
}

const BAR_COUNT = 28;
const INITIAL_BARS = Array.from({ length: BAR_COUNT }, (_, i) =>
  Math.round(18 + Math.sin(i * 0.45) * 12 + (i % 3) * 4)
);

function isSameOriginUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")) {
    return true;
  }
  if (url.startsWith("blob:")) {
    return true;
  }
  if (typeof window === "undefined") return false;
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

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
  const [dspActive, setDspActive] = useState(false);

  const rawAudioRef = useRef<HTMLAudioElement | null>(null);
  const studioAudioRef = useRef<HTMLAudioElement | null>(null);
  const dspRigRef = useRef<RawDspRig | null>(null);
  const barRefs = useRef<Array<SVGRectElement | null>>([]);
  const rafRef = useRef<number>(0);
  const startedOnceRef = useRef<boolean>(false);

  const safeRawMediaUrl =
    sanitizeMediaUrl(rawMediaUrl, { allowBlob: true, allowExternalHttp: true }) ?? "";
  const safeStudioPreviewUrl =
    sanitizeMediaUrl(studioPreviewUrl, { allowBlob: true, allowExternalHttp: true }) ?? "";
  const studioIsSameOrigin = isSameOriginUrl(safeStudioPreviewUrl);

  /**
   * Builds a genuine browser Web Audio API DSP graph mirroring FFmpeg's rescue EQ chain:
   *  - Bypass path: raw -> rawBypassGain -> analyser -> destination
   *  - Rescue EQ path: raw -> HPF(45Hz) -> LPF(16.5kHz) -> Peak(320Hz,-5.0dB)
   *    -> Peak(4.5kHz,-4.0dB) -> HighShelf(10kHz,+2.8dB) -> DynamicsCompressor -> makeup(1.24)
   *    -> eqProcessedGain -> analyser -> destination
   * Remote Deezer studio previews stay un-CORS'd outside AudioContext so zero CORS errors occur.
   */
  const ensureDspRig = useCallback((): RawDspRig | null => {
    const raw = rawAudioRef.current;
    const studio = studioAudioRef.current;
    if (!raw || typeof window === "undefined") return null;

    if (!dspRigRef.current || dspRigRef.current.sourceEl !== raw) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) return null;

        const ctx = new AudioCtx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.78;
        analyser.connect(ctx.destination);

        const rawSource = ctx.createMediaElementSource(raw);

        // Path A: Unprocessed raw mic bypass
        const rawBypassGain = ctx.createGain();
        rawBypassGain.gain.value = 0;
        rawSource.connect(rawBypassGain);
        rawBypassGain.connect(analyser);

        // Path B: Real-time Rescue EQ + Dynamics Mastering matching FFmpeg eq_master
        const hpf = ctx.createBiquadFilter();
        hpf.type = "highpass";
        hpf.frequency.value = 45;
        hpf.Q.value = 0.707;

        const lpf = ctx.createBiquadFilter();
        lpf.type = "lowpass";
        lpf.frequency.value = 16500;
        lpf.Q.value = 0.707;

        const mudCut = ctx.createBiquadFilter();
        mudCut.type = "peaking";
        mudCut.frequency.value = 320;
        mudCut.Q.value = 1.3;
        mudCut.gain.value = -5.0;

        const deEss = ctx.createBiquadFilter();
        deEss.type = "peaking";
        deEss.frequency.value = 4500;
        deEss.Q.value = 1.8;
        deEss.gain.value = -4.0;

        const airBoost = ctx.createBiquadFilter();
        airBoost.type = "highshelf";
        airBoost.frequency.value = 10000;
        airBoost.gain.value = 2.8;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -18;
        compressor.knee.value = 14;
        compressor.ratio.value = 3.8;
        compressor.attack.value = 0.008;
        compressor.release.value = 0.16;

        const makeupGain = ctx.createGain();
        makeupGain.gain.value = 1.24;

        const eqProcessedGain = ctx.createGain();
        eqProcessedGain.gain.value = 1;

        rawSource
          .connect(hpf)
          .connect(lpf)
          .connect(mudCut)
          .connect(deEss)
          .connect(airBoost)
          .connect(compressor)
          .connect(makeupGain)
          .connect(eqProcessedGain)
          .connect(analyser);

        dspRigRef.current = {
          ctx,
          sourceEl: raw,
          analyser,
          bins: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
          rawBypassGain,
          eqProcessedGain,
        };
        setDspActive(true);
      } catch {
        return null;
      }
    }

    const rig = dspRigRef.current;
    if (rig && studio && studioIsSameOrigin && rig.studioAttachedEl !== studio) {
      try {
        const studioSource = rig.ctx.createMediaElementSource(studio);
        const studioGain = rig.ctx.createGain();
        studioGain.gain.value = 0;
        studioSource.connect(studioGain);
        studioGain.connect(rig.analyser);
        // The previous studio element (replaced after a local↔remote remount)
        // is gone — disconnect its graph gain so only the live one is fed.
        if (rig.studioGain) {
          rig.studioGain.disconnect();
        }
        rig.studioGain = studioGain;
        rig.studioAttachedEl = studio;
      } catch {
        // External or already connected; native audio fallback remains active
      }
    }

    if (rig && rig.ctx.state === "suspended") {
      void rig.ctx.resume().catch(() => {});
    }
    return rig;
  }, [studioIsSameOrigin]);

  const applyRouting = useCallback(() => {
    const raw = rawAudioRef.current;
    const studio = studioAudioRef.current;
    if (!raw || !studio) return;

    const rig = dspRigRef.current;
    const bed = Math.max(0, Math.min(0.25, crowdBedPct / 100));

    if (rig) {
      const now = rig.ctx.currentTime;
      const ramp = (param: AudioParam, target: number) => {
        param.cancelScheduledValues(now);
        param.setTargetAtTime(target, now, 0.025);
      };

      // Studio audio only flows through the Web Audio graph when the CURRENT
      // studio element is the graph-attached one (same-origin). A remote Deezer
      // preview must play natively: routing it through a MediaElementSourceNode
      // outputs spec-mandated silence (no CORS), which used to leave the
      // PROCESSED side permanently silent after switching tracks.
      const studioViaGraph = Boolean(
        rig.studioGain && rig.studioAttachedEl === studio
      );

      raw.muted = false;
      raw.volume = 1.0;

      if (auditionSide === "raw") {
        ramp(rig.rawBypassGain.gain, 1.0);
        ramp(rig.eqProcessedGain.gain, 0.0);
        if (studioViaGraph) {
          ramp(rig.studioGain!.gain, 0.0);
          studio.muted = false;
        } else {
          studio.muted = true;
        }
      } else if (mode === "eq_master") {
        ramp(rig.rawBypassGain.gain, 0.0);
        ramp(rig.eqProcessedGain.gain, 1.0);
        if (studioViaGraph) {
          ramp(rig.studioGain!.gain, 0.0);
          studio.muted = false;
        } else {
          studio.muted = true;
        }
      } else {
        ramp(rig.rawBypassGain.gain, 0.0);
        ramp(rig.eqProcessedGain.gain, bed);
        if (studioViaGraph) {
          ramp(rig.studioGain!.gain, 1.0);
          studio.muted = false;
          studio.volume = 1.0;
        } else {
          studio.muted = false;
          studio.volume = 1.0;
        }
      }
      return;
    }

    if (auditionSide === "raw") {
      raw.muted = false;
      raw.volume = 1.0;
      studio.muted = true;
    } else if (mode === "replace") {
      studio.muted = false;
      studio.volume = 1.0;
      raw.muted = bed <= 0.005;
      raw.volume = bed;
    } else {
      raw.muted = false;
      raw.volume = 0.96;
      studio.muted = true;
    }
  }, [auditionSide, crowdBedPct, mode]);

  // Pause audio elements and close AudioContext cleanly on unmount
  useEffect(() => {
    const rawEl = rawAudioRef.current;
    const studioEl = studioAudioRef.current;
    return () => {
      rawEl?.pause();
      studioEl?.pause();
      const rig = dspRigRef.current;
      dspRigRef.current = null;
      if (rig && rig.ctx.state !== "closed") {
        void rig.ctx.close().catch(() => {});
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

  // Sync mute, live Web Audio DSP routing, and active playback immediately on A/B toggle, mode toggle, or crowd bed drag
  useEffect(() => {
    applyRouting();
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

      const rig = dspRigRef.current;
      let fftTotal = 0;
      if (rig) {
        rig.analyser.getByteFrequencyData(rig.bins);
        for (let b = 0; b < rig.bins.length; b++) {
          fftTotal += rig.bins[b];
        }
      }

      const useRealFft =
        Boolean(rig) &&
        fftTotal > 0 &&
        (auditionSide === "raw" ||
          mode === "eq_master" ||
          Boolean(rig?.studioGain));
      const binCount = rig ? rig.bins.length : 128;
      let sum = 0;

      for (let i = 0; i < BAR_COUNT; i++) {
        const norm = i / (BAR_COUNT - 1);
        let val: number;

        if (useRealFft && rig) {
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
            const v = rig.bins[b];
            if (v > peak) peak = v;
          }
          val = Math.max(8, Math.min(96, (peak / 255) * 102));
        } else {
          // Remote non-CORS preview fallback with optional live crowd FFT boost
          const crowdBoost =
            rig && fftTotal > 0
              ? (rig.bins[Math.min(binCount - 1, i * 2)] / 255) * 28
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
        energyRef.current = Math.min(1, sum / (BAR_COUNT * 82));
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
      ensureDspRig();
      applyRouting();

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
      applyRouting();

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
        src={safeRawMediaUrl || undefined}
        crossOrigin="anonymous"
        loop
        preload="metadata"
      />
      {/* Local studio/blob uses CORS for FFT; remote Deezer previews stay un-CORS'd for zero errors.
          The key remounts the element when the origin class changes: an element once attached to
          the Web Audio graph stays bound forever, and re-using it for a remote (un-CORS'd) src
          would output spec-mandated silence. */}
      <audio
        key={studioIsSameOrigin ? "studio-local" : "studio-remote"}
        ref={studioAudioRef}
        src={safeStudioPreviewUrl || undefined}
        crossOrigin={studioIsSameOrigin ? "anonymous" : undefined}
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
          preserveAspectRatio="none"
          aria-label="Live audio frequency and EQ curve visualizer"
        >
          <defs>
            <linearGradient id="eqFillGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={curveColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={curveColor} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {[24, 48, 72].map((y) => (
            <line
              key={y}
              x1="0"
              y1={y}
              x2="320"
              y2={y}
              stroke="rgba(255,255,255,0.06)"
              strokeDasharray="3 4"
            />
          ))}
          {[56, 134, 212, 274].map((x) => (
            <line
              key={x}
              x1={x}
              y1="0"
              x2={x}
              y2="96"
              stroke="rgba(255,255,255,0.05)"
            />
          ))}

          {INITIAL_BARS.map((initVal, idx) => {
            const x = 4 + idx * 11.2;
            const h = (initVal / 100) * 68;
            return (
              <rect
                key={idx}
                ref={(el) => {
                  barRefs.current[idx] = el;
                }}
                x={x}
                y={94 - h}
                width="6.5"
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
            strokeWidth="2.2"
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
        <div className="flex items-center justify-between gap-2">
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
          {dspActive && isPlaying && (
            <span className="shrink-0 text-[9px] font-bold text-[#D9FF00]">
              DSP FFT LIVE
            </span>
          )}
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
