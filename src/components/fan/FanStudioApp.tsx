"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  Film,
  Loader2,
  QrCode,
  SlidersHorizontal,
  Upload,
  X,
} from "lucide-react";
import { BRAND_THEME } from "@/lib/brand-theme";
import type { ClipJob, FanChannel } from "@/lib/schema";
import type { StageTimetable, TimetableSlot } from "@/lib/timetable";
import { SmpteClock } from "@/components/SmpteClock";
import {
  SpatialStageCanvas,
  type SpatialOrbitalNode,
} from "@/components/SpatialStageCanvas";
import {
  TrackSearchPicker,
  type SelectedCatalogTrack,
} from "@/components/TrackSearchPicker";
import { ReelResultPlayer } from "./ReelResultPlayer";
import { StageQrModal } from "./StageQrModal";

interface FanStudioAppProps {
  initialStageQr: string;
  timetable: StageTimetable;
  fallbackJobs: ClipJob[];
}

const STAGE_NUMBERS: Record<string, string> = {
  main_stage: "01",
  arena_stage: "02",
  side_stage: "03",
};

const STAGE_ACCENTS: Record<string, string> = {
  main_stage: BRAND_THEME.volt,
  arena_stage: BRAND_THEME.magenta,
  side_stage: BRAND_THEME.coral,
};

export function FanStudioApp({
  initialStageQr,
  timetable,
  fallbackJobs,
}: FanStudioAppProps) {
  const [stageQr, setStageQr] = useState(initialStageQr);
  const [qrOpen, setQrOpen] = useState(false);
  const [controlsSheetOpen, setControlsSheetOpen] = useState(false);

  const sampleSlots = useMemo(() => {
    const list: TimetableSlot[] = [];
    const seen = new Set<string>();
    for (const s of timetable.slots) {
      if (!seen.has(s.sample_raw_filename)) {
        seen.add(s.sample_raw_filename);
        list.push(s);
      }
    }
    return list;
  }, [timetable.slots]);

  const stageMatchingSample =
    sampleSlots.find((s) => s.stage_qr === stageQr) ?? sampleSlots[0];

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [selectedSampleId, setSelectedSampleId] = useState<string>(
    stageMatchingSample?.id ?? "slot_the_motans_main"
  );
  const [channel, setChannel] = useState<FanChannel>("whatsapp");
  const [contact, setContact] = useState("+40722419820");
  const [ugcConsent, setUgcConsent] = useState(true);
  const [audioMode, setAudioMode] = useState<"eq_master" | "replace">(
    "replace"
  );
  const [crowdBedPct, setCrowdBedPct] = useState<number>(15);
  const [audioMastering, setAudioMastering] = useState(true);
  const [selectedCatalogTrack, setSelectedCatalogTrack] =
    useState<SelectedCatalogTrack | null>(null);
  const [overrideArtist, setOverrideArtist] = useState("");
  const [overrideTrackTitle, setOverrideTrackTitle] = useState("");

  const [isRendering, setIsRendering] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resultJob, setResultJob] = useState<ClipJob | null>(null);

  // Live Web Audio API connection from ReelResultPlayer -> 3D SpatialStageCanvas
  const [activeAudioEl, setActiveAudioEl] = useState<HTMLMediaElement | null>(
    null
  );
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const currentStage =
    timetable.stages.find((s) => s.stage_qr === stageQr) ?? timetable.stages[0];
  const activeSampleSlot =
    sampleSlots.find((s) => s.id === selectedSampleId) ?? sampleSlots[0];

  const handleSelectSlot = useCallback(
    (slotId: string) => {
      const slot = sampleSlots.find((s) => s.id === slotId);
      if (!slot) return;
      setSelectedFiles([]);
      setSelectedSampleId(slot.id);
      setStageQr(slot.stage_qr);
      if (fileInputRef.current) fileInputRef.current.value = "";
    },
    [sampleSlots]
  );

  // Orbital 3D satellite nodes (clicking any 3D satellite switches stage/clip directly!)
  const orbitalNodes = useMemo<SpatialOrbitalNode[]>(
    () =>
      sampleSlots.map((slot, idx) => ({
        id: slot.id,
        label: `${STAGE_NUMBERS[slot.stage_qr] ?? `0${idx + 1}`} ${slot.artist}`,
        sublabel: slot.track_title,
        color: STAGE_ACCENTS[slot.stage_qr] ?? BRAND_THEME.volt,
        active: selectedFiles.length === 0 && selectedSampleId === slot.id,
        orbitRadius: 2.55 + (idx % 2) * 0.48,
        orbitSpeed: 0.24 + idx * 0.05,
        orbitTilt: (idx - 1) * 0.45,
        initialAngle: (idx / Math.max(1, sampleSlots.length)) * Math.PI * 2,
      })),
    [sampleSlots, selectedFiles.length, selectedSampleId]
  );

  // Discrete 12-Second Stage Resilience Fallback
  const triggerResilienceFallback = useCallback(() => {
    abortControllerRef.current?.abort();
    const matched =
      fallbackJobs.find((j) => j.fan.stage_qr === stageQr) ??
      fallbackJobs.find(
        (j) =>
          j.audio_match.artist.toLowerCase() ===
          activeSampleSlot?.artist.toLowerCase()
      ) ??
      fallbackJobs[0];

    if (matched) {
      setIsRendering(false);
      setErrorMsg(null);
      setResultJob({
        ...matched,
        fan: {
          ...matched.fan,
          contact: contact.trim() || matched.fan.contact,
          channel,
          stage_qr: stageQr,
        },
        meta: {
          ...matched.meta,
          fallback_used: true,
        },
      });
    }
  }, [activeSampleSlot?.artist, channel, contact, fallbackJobs, stageQr]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "f"
      ) {
        e.preventDefault();
        triggerResilienceFallback();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [triggerResilienceFallback]);

  useEffect(() => {
    if (!isRendering) return;
    const start = Date.now();
    const tick = setInterval(() => {
      const sec = (Date.now() - start) / 1000;
      setElapsedSec(sec);
      if (sec >= 12.0 && selectedFiles.length === 0) {
        clearInterval(tick);
        triggerResilienceFallback();
      }
    }, 100);
    return () => clearInterval(tick);
  }, [isRendering, selectedFiles.length, triggerResilienceFallback]);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).slice(0, 3);
    if (files.length > 0) {
      setSelectedFiles(files);
      setErrorMsg(null);
    }
  };

  const handleRender = async () => {
    setErrorMsg(null);
    setControlsSheetOpen(false);

    if (!contact.trim()) {
      setControlsSheetOpen(true);
      setErrorMsg("Enter a WhatsApp, SMS, or email contact.");
      return;
    }
    if (!ugcConsent) {
      setControlsSheetOpen(true);
      setErrorMsg("Confirm clip clearance to render your reel.");
      return;
    }

    setIsRendering(true);
    setElapsedSec(0);
    setResultJob(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const effectiveArtist =
        selectedCatalogTrack?.artist || overrideArtist.trim() || undefined;
      const effectiveTrack =
        selectedCatalogTrack?.track_title ||
        overrideTrackTitle.trim() ||
        undefined;
      const effectivePreviewUrl =
        selectedCatalogTrack?.source === "deezer_live"
          ? selectedCatalogTrack.preview_url
          : undefined;

      let response: Response;
      if (selectedFiles.length > 0) {
        const fd = new FormData();
        for (const f of selectedFiles) {
          fd.append("files", f);
        }
        fd.append("contact", contact.trim());
        fd.append("channel", channel);
        fd.append("stage_qr", stageQr);
        fd.append("ugc_consent", "true");
        fd.append("audio_mode", audioMode);
        fd.append("crowd_bed_pct", String(crowdBedPct));
        fd.append("audio_mastering", String(audioMastering));
        if (effectiveArtist) fd.append("override_artist", effectiveArtist);
        if (effectiveTrack) fd.append("override_track_title", effectiveTrack);
        if (effectivePreviewUrl) {
          fd.append("override_preview_url", effectivePreviewUrl);
        }
        if (selectedCatalogTrack?.album_cover_medium) {
          fd.append(
            "override_cover_medium",
            selectedCatalogTrack.album_cover_medium
          );
        }
        if (selectedCatalogTrack?.album_cover_xl) {
          fd.append("override_cover_xl", selectedCatalogTrack.album_cover_xl);
        }
        if (selectedCatalogTrack?.stream_url) {
          fd.append("override_stream_url", selectedCatalogTrack.stream_url);
        }
        response = await fetch("/api/clips", {
          method: "POST",
          body: fd,
          signal: controller.signal,
        });
      } else {
        response = await fetch("/api/clips", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sample_slot_id: selectedSampleId,
            contact: contact.trim(),
            channel,
            stage_qr: stageQr,
            ugc_consent: true,
            audio_mode: audioMode,
            crowd_bed_pct: crowdBedPct,
            audio_mastering: audioMastering,
            override_artist: effectiveArtist,
            override_track_title: effectiveTrack,
            override_preview_url: effectivePreviewUrl,
            override_cover_medium: selectedCatalogTrack?.album_cover_medium,
            override_cover_xl: selectedCatalogTrack?.album_cover_xl,
            override_stream_url: selectedCatalogTrack?.stream_url,
          }),
          signal: controller.signal,
        });
      }

      const data = (await response.json()) as { job?: ClipJob; error?: string };
      if (!response.ok || !data.job) {
        throw new Error(data.error || "Could not create your reel.");
      }
      setResultJob(data.job);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to render concert reel."
      );
    } finally {
      setIsRendering(false);
    }
  };

  const displayArtist =
    selectedCatalogTrack?.artist ||
    (selectedFiles.length > 0
      ? selectedFiles[0].name.replace(/\.[^.]+$/, "")
      : activeSampleSlot?.artist || "Live Stage");
  const displayTrack =
    selectedCatalogTrack?.track_title ||
    (selectedFiles.length > 0
      ? `${selectedFiles.length} Uploaded Clip${selectedFiles.length > 1 ? "s" : ""}`
      : activeSampleSlot?.track_title || "Studio Sync");

  const activeAccent =
    audioMode === "eq_master"
      ? BRAND_THEME.cyan
      : STAGE_ACCENTS[stageQr] ?? BRAND_THEME.volt;

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden">
      {/* Full-Viewport Interactive 3D WebGL Sonic Stage Core */}
      <SpatialStageCanvas
        mode="fan"
        nodes={orbitalNodes}
        onNodeSelect={handleSelectSlot}
        audioElement={activeAudioEl}
        isPlaying={isAudioPlaying}
        isProcessing={isRendering}
        dockShift={resultJob ? "left" : "center"}
        accentHex={activeAccent}
      />

      {/* Minimal Floating Liquid-Glass Spatial HUD (pointer-events-none frame so 3D canvas is draggable everywhere) */}
      <div className="pointer-events-none relative z-10 mx-auto flex min-h-screen max-w-6xl flex-col justify-between px-4 py-4 sm:px-6 sm:py-5">
        {/* HUD Element 1: Ultra-Minimal Top Floating Bar */}
        <header className="liquid-nav pointer-events-auto flex items-center justify-between gap-2 rounded-full px-3 py-2 sm:px-5">
          <div className="flex shrink-0 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#D9FF00]/16 text-[#D9FF00] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
              <AudioLines className="h-3.5 w-3.5" />
            </span>
            <span className="whitespace-nowrap text-[13px] font-bold tracking-tight uppercase text-[#F7F7F2] sm:text-sm">
              ENCORECUT
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setQrOpen(true)}
              className="glass-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-semibold text-[#F7F7F2] hover:border-[#D9FF00]/60 hover:text-[#D9FF00] transition-colors cursor-pointer sm:px-3.5"
            >
              <QrCode className="h-3.5 w-3.5 text-[#D9FF00]" />
              <span className="whitespace-nowrap">
                {STAGE_NUMBERS[stageQr] ?? "01"} {currentStage.name}
              </span>
            </button>

            <Link
              href="/war-room"
              className="inline-flex items-center gap-1 rounded-full bg-[#D9FF00] px-3 py-1.5 text-[11px] font-bold uppercase text-[#07070A] hover:bg-[#EAFF66] transition-colors sm:px-3.5"
            >
              <span className="whitespace-nowrap">War Room</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </header>

        {/* HUD Element 2: Open Spatial Centerpiece / Floating Cinema Frame */}
        <main
          className={`my-auto flex flex-1 flex-col items-center ${
            resultJob || isRendering
              ? "justify-center py-4"
              : "justify-between py-3 sm:py-4"
          }`}
        >
          {resultJob ? (
            <ReelResultPlayer
              job={resultJob}
              onReset={() => {
                setResultJob(null);
                setErrorMsg(null);
              }}
              onAudioSourceChange={(el, playing) => {
                setActiveAudioEl(el);
                setIsAudioPlaying(playing);
              }}
            />
          ) : isRendering ? (
            <div className="glass-overlay-pill pointer-events-auto flex flex-col items-center gap-2 rounded-3xl px-7 py-5 text-center">
              <div className="flex items-center gap-2.5 font-mono-tech text-xs font-bold tracking-[0.2em] uppercase text-[#D9FF00]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>
                  {audioMode === "eq_master"
                    ? "Rescue EQ + Mastering"
                    : "Studio Sync + 9:16 Render"}
                </span>
              </div>
              <div className="text-lg font-bold uppercase tracking-tight text-[#F7F7F2]">
                {displayArtist} — {displayTrack}
              </div>
              <div className="font-mono-tech text-[11px] text-[#00E5FF]">
                {elapsedSec.toFixed(1)}s • FFmpeg H.264 / -14 LUFS
              </div>
            </div>
          ) : (
            <>
              {/* Upper Sculptural Floating Stage Readout — completely clear of the central 3D Sonic Core */}
              <div className="flex flex-col items-center pt-1 text-center">
                <div className="font-mono-tech mb-1 inline-flex items-center gap-2 text-[10px] font-bold tracking-[0.26em] uppercase text-[#D9FF00]">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#D9FF00]" />
                  <span>
                    {STAGE_NUMBERS[stageQr] ?? "01"} / {currentStage.name}
                  </span>
                </div>
                <h1 className="max-w-xl text-3xl font-bold leading-[0.94] tracking-[-0.03em] uppercase text-[#F7F7F2] drop-shadow-[0_4px_24px_rgba(0,0,0,0.9)] sm:text-5xl">
                  {displayArtist}
                </h1>
                <div className="mt-1 font-mono-tech text-xs font-semibold tracking-[0.2em] uppercase text-[#00E5FF]">
                  {displayTrack}
                </div>
              </div>

              {/* Lower Minimal Interaction Cue — cleanly pinned above bottom dock */}
              <div className="pb-1">
                <div className="font-mono-tech rounded-full border border-white/12 bg-black/45 px-3.5 py-1 text-[10px] tracking-[0.2em] uppercase text-[#9CA3AF] backdrop-blur-md">
                  Drag 3D Core to Orbit • Tap Orbital Node to Switch
                </div>
              </div>
            </>
          )}
        </main>

        {/* HUD Element 3: Bottom Floating Liquid-Glass Control Dock */}
        {!resultJob && (
          <section className="pointer-events-auto mx-auto w-full max-w-3xl space-y-2.5">
            {errorMsg && (
              <div className="glass-overlay-pill mx-auto flex max-w-md items-center justify-center gap-2 rounded-full border-[#FF4D1C]/60 px-4 py-2 text-xs text-[#FF4D1C]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="glass-panel flex flex-col gap-3 p-3 sm:p-3.5">
              {/* Dock Row 1: 1-Tap Orbital Stage Clips + Phone Upload */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="group"
                  aria-label="Select Stage Clip"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {sampleSlots.map((slot) => {
                    const active =
                      selectedFiles.length === 0 &&
                      selectedSampleId === slot.id;
                    return (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={() => handleSelectSlot(slot.id)}
                        className={`rounded-full px-3 py-1.5 text-[11px] font-bold transition-all cursor-pointer ${
                          active
                            ? "bg-[#D9FF00] text-[#07070A]"
                            : "glass-inset text-[#9CA3AF] hover:text-[#F7F7F2]"
                        }`}
                      >
                        <span className="font-mono-tech mr-1 opacity-75">
                          {STAGE_NUMBERS[slot.stage_qr] ?? "01"}
                        </span>
                        {slot.artist}
                      </button>
                    );
                  })}
                </div>

                <label className="glass-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold text-[#F7F7F2] hover:border-[#00E5FF]/60 hover:text-[#00E5FF] transition-colors cursor-pointer">
                  <Upload className="h-3.5 w-3.5 text-[#00E5FF]" />
                  <span>
                    {selectedFiles.length > 0
                      ? `${selectedFiles.length} Clip${selectedFiles.length > 1 ? "s" : ""}`
                      : "Upload MP4"}
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*"
                    multiple
                    onChange={handleFilePick}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Dock Row 2: Audio Mode Pill + Song/Options Sheet + Primary Volt CTA */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div
                    role="group"
                    aria-label="Audio Processing Mode"
                    className="glass-inset inline-flex items-center gap-1 rounded-full p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => setAudioMode("eq_master")}
                      className={`rounded-full px-3 py-1.5 text-[11px] font-bold transition-all cursor-pointer ${
                        audioMode === "eq_master"
                          ? "bg-[#00E5FF] text-[#07070A]"
                          : "text-[#9CA3AF] hover:text-white"
                      }`}
                    >
                      EQ Rescue
                    </button>
                    <button
                      type="button"
                      onClick={() => setAudioMode("replace")}
                      className={`rounded-full px-3 py-1.5 text-[11px] font-bold transition-all cursor-pointer ${
                        audioMode === "replace"
                          ? "bg-[#D9FF00] text-[#07070A]"
                          : "text-[#9CA3AF] hover:text-white"
                      }`}
                    >
                      Studio Replace
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setControlsSheetOpen(true)}
                    className="glass-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold text-[#F7F7F2] hover:border-[#D9FF00]/60 cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[#00E5FF]" />
                    <span>
                      {selectedCatalogTrack
                        ? `${selectedCatalogTrack.artist}`
                        : "Song & Mix"}
                    </span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={isRendering}
                  onClick={handleRender}
                  className="liquid-cta inline-flex flex-1 items-center justify-center gap-2 rounded-full px-5 py-2.5 text-xs font-bold tracking-wider uppercase transition-all cursor-pointer disabled:opacity-50 sm:flex-none"
                >
                  <span>Render 9:16 Reel</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Discrete Stage Timecode Line */}
            <div className="flex items-center justify-between px-2 text-[10px] text-[#636878]">
              <span className="font-mono-tech uppercase tracking-widest">
                EncoreCut Spatial Stage
              </span>
              <SmpteClock onTriggerFallback={triggerResilienceFallback} />
            </div>
          </section>
        )}
      </div>

      {/* Slide-Up Liquid-Glass Song Search, Crowd Bed & Delivery Sheet (Secondary controls tucked cleanly away) */}
      {controlsSheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Song Search and Delivery Options"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 backdrop-blur-md sm:items-center sm:p-4"
        >
          <div className="glass-modal w-full max-w-lg rounded-3xl p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <div className="font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#D9FF00]">
                  Audio &amp; Delivery Console
                </div>
                <h2 className="text-base font-bold uppercase text-[#F7F7F2]">
                  Live Song Search, Mix &amp; Contact
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setControlsSheetOpen(false)}
                aria-label="Close Audio Options"
                className="glass-pill rounded-full p-2 text-[#9CA3AF] hover:text-white cursor-pointer"
              >
                <X className="pointer-events-none h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              {/* Live Keyless Deezer Catalog Search */}
              <div>
                <div className="mb-1.5 text-[11px] font-semibold text-[#9CA3AF]">
                  Search Any Song or Artist (Auto-detects metadata if empty)
                </div>
                <TrackSearchPicker
                  selectedTrack={selectedCatalogTrack}
                  onSelect={(track) => {
                    setSelectedCatalogTrack(track);
                    if (track) {
                      setOverrideArtist("");
                      setOverrideTrackTitle("");
                    }
                  }}
                />
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={overrideArtist}
                    onChange={(e) => {
                      setOverrideArtist(e.target.value);
                      if (e.target.value) setSelectedCatalogTrack(null);
                    }}
                    placeholder="Manual artist (optional)"
                    className="rounded-full border border-white/12 bg-black/40 px-3.5 py-1.5 text-xs text-[#F7F7F2] placeholder-[#636878] focus:border-[#D9FF00] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={overrideTrackTitle}
                    onChange={(e) => {
                      setOverrideTrackTitle(e.target.value);
                      if (e.target.value) setSelectedCatalogTrack(null);
                    }}
                    placeholder="Manual title (optional)"
                    className="rounded-full border border-white/12 bg-black/40 px-3.5 py-1.5 text-xs text-[#F7F7F2] placeholder-[#636878] focus:border-[#D9FF00] focus:outline-none"
                  />
                </div>
              </div>

              {/* Crowd Bed & Mastering */}
              {audioMode === "replace" && (
                <div className="glass-inset flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                  <span className="text-[#9CA3AF]">Live Crowd Bed</span>
                  <input
                    type="range"
                    aria-label="Crowd Bed Percentage"
                    min={0}
                    max={25}
                    step={1}
                    value={crowdBedPct}
                    onChange={(e) => setCrowdBedPct(Number(e.target.value))}
                    className="flex-1 accent-[#D9FF00]"
                  />
                  <span className="font-mono-tech w-9 text-right font-bold text-[#D9FF00]">
                    {crowdBedPct}%
                  </span>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-[#9CA3AF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={audioMastering}
                  onChange={(e) => setAudioMastering(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#D9FF00]"
                />
                <span>
                  FFmpeg Mastering (
                  <span className="font-mono-tech text-[#00E5FF]">
                    highpass • eq • acompressor • loudnorm • alimiter
                  </span>
                  )
                </span>
              </label>

              {/* Contact & Clearance */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <div className="glass-inset grid grid-cols-3 gap-1 rounded-full p-1 sm:col-span-5">
                  {(["whatsapp", "sms", "email"] as const).map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => {
                        setChannel(ch);
                        if (ch === "email" && contact.startsWith("+")) {
                          setContact("fan@liveconcert.io");
                        } else if (ch !== "email" && contact.includes("@")) {
                          setContact("+40722419820");
                        }
                      }}
                      className={`rounded-full py-1.5 text-[11px] font-bold cursor-pointer ${
                        channel === ch
                          ? "bg-white/18 text-white"
                          : "text-[#9CA3AF]"
                      }`}
                    >
                      {ch === "whatsapp"
                        ? "WhatsApp"
                        : ch === "sms"
                          ? "SMS"
                          : "Email"}
                    </button>
                  ))}
                </div>
                <input
                  type={channel === "email" ? "email" : "text"}
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  className="glass-inset font-mono-tech rounded-full px-4 py-2 text-xs text-[#F7F7F2] focus:border-[#D9FF00] focus:outline-none sm:col-span-7"
                />
              </div>

              <label className="flex items-start gap-2 text-xs text-[#9CA3AF] cursor-pointer">
                <input
                  type="checkbox"
                  checked={ugcConsent}
                  onChange={(e) => setUgcConsent(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#D9FF00]"
                />
                <span>
                  Clear clip for official artist &amp; live event highlights and
                  unlock my HD studio reel.
                </span>
              </label>

              {selectedFiles.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedFiles.map((f) => (
                    <span
                      key={f.name}
                      className="glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono-tech text-[10px] text-[#00E5FF]"
                    >
                      <Film className="h-3 w-3" />
                      {f.name}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setControlsSheetOpen(false)}
                  className="glass-pill rounded-full px-4 py-2 text-xs font-semibold text-[#F7F7F2] cursor-pointer"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={handleRender}
                  className="liquid-cta rounded-full px-5 py-2 text-xs font-bold uppercase cursor-pointer"
                >
                  Render 9:16 Now
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <StageQrModal
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        stageQr={stageQr}
        stageName={currentStage.name}
      />
    </div>
  );
}
