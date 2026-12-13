"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Compass,
  Eye,
  Film,
  Globe2,
  Layers,
  Loader2,
  Music,
  Orbit,
  QrCode,
  Radio,
  Send,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Waves,
} from "lucide-react";
import type { ArtistSetting, ClipJob, SupercutRecord } from "@/lib/schema";
import type { FeedTab } from "@/lib/social/schema";
import type { StageTimetable } from "@/lib/timetable";
import type { SystemStatusSnapshot } from "@/lib/server-bootstrap";
import {
  SOLAR_PLANETS,
  getMoonConfig,
  getPlanetConfig,
  type MoonId,
  type PlanetId,
} from "@/lib/solar-system-config";
import {
  SolarSystemNav,
  getDefaultCoreDescriptors,
} from "@/components/SolarSystemNav";
import {
  UniverseMapModal,
  type UniverseMapTab,
} from "@/components/UniverseMapModal";
import type { SolarEngineHandle } from "@/lib/graphics-engine/visual-config";
import {
  DEFAULT_UNIVERSE_ID,
  buildUniversePlanetDescriptors,
  getPlanetSpriteUrl,
  getPlanetSummary,
  getUniverseFromManifest,
  importanceAccentColor,
  loadUniverseManifest,
  readStoredQualityPreference,
  writeStoredQualityPreference,
  type DynamicPlanetDescriptor,
  type EffectiveRenderMode,
  type MultiverseManifest,
  type QualityPreference,
} from "@/lib/universe-assets";
import {
  TrackSearchPicker,
  type SelectedCatalogTrack,
} from "@/components/TrackSearchPicker";
import { OnboardingTour } from "@/components/OnboardingTour";
import type { TourPlanetId } from "@/lib/tour/tour-steps";
import { sanitizeMediaUrl } from "@/components/security/sanitize";

// Lazy-load heavy Moon workspaces & modals to shrink the initial JS bundle
const AudioStudioVisualizer = dynamic(
  () =>
    import("@/components/audio/AudioStudioVisualizer").then(
      (m) => m.AudioStudioVisualizer
    ),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-3 border-y border-white/10 py-4">
        <div className="flex items-center gap-2 font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00E5FF]" />
          <span>Loading live audio studio...</span>
        </div>
        <div className="h-24 w-full animate-pulse bg-white/[0.04]" />
      </div>
    ),
  }
);
const PhaseLockVisualizer = dynamic(
  () =>
    import("@/components/fan/PhaseLockVisualizer").then(
      (m) => m.PhaseLockVisualizer
    ),
  { ssr: false }
);
const ReelResultPlayer = dynamic(
  () =>
    import("@/components/fan/ReelResultPlayer").then((m) => m.ReelResultPlayer),
  {
    ssr: false,
    loading: () => (
      <div className="flex w-full flex-col items-center gap-3 py-4">
        <div className="flex aspect-[9/16] w-full max-w-[168px] items-center justify-center rounded-[26px] border border-white/12 bg-black/80 sm:max-w-[210px]">
          <Loader2 className="h-5 w-5 animate-spin text-[#D9FF00]" />
        </div>
        <div className="font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]">
          Loading 9:16 master player...
        </div>
      </div>
    ),
  }
);
const VisualTunerOverlay = dynamic(
  () =>
    import("@/components/VisualTunerOverlay").then((m) => m.VisualTunerOverlay),
  { ssr: false }
);
const StageQrModal = dynamic(
  () => import("@/components/fan/StageQrModal").then((m) => m.StageQrModal),
  { ssr: false }
);
const ClipInspectorDrawer = dynamic(
  () =>
    import("@/components/war-room/ClipInspectorDrawer").then(
      (m) => m.ClipInspectorDrawer
    ),
  { ssr: false }
);
const FanCrmTab = dynamic(
  () => import("@/components/war-room/FanCrmTab").then((m) => m.FanCrmTab),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center gap-2 py-8 font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]">
        <Loader2 className="h-4 w-4 animate-spin text-[#FF2A85]" />
        <span>Loading Fan CRM...</span>
      </div>
    ),
  }
);
const RightsQueueTab = dynamic(
  () =>
    import("@/components/war-room/RightsQueueTab").then(
      (m) => m.RightsQueueTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center gap-2 py-8 font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]">
        <Loader2 className="h-4 w-4 animate-spin text-[#D9FF00]" />
        <span>Loading Approvals Queue...</span>
      </div>
    ),
  }
);
const SponsorRoiTab = dynamic(
  () =>
    import("@/components/war-room/SponsorRoiTab").then((m) => m.SponsorRoiTab),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center gap-2 py-8 font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]">
        <Loader2 className="h-4 w-4 animate-spin text-[#00E5FF]" />
        <span>Loading Sponsors &amp; ROI...</span>
      </div>
    ),
  }
);
const SupercutModal = dynamic(
  () =>
    import("@/components/war-room/SupercutModal").then((m) => m.SupercutModal),
  { ssr: false }
);
const SocialFeedView = dynamic(
  () =>
    import("@/components/feed/SocialFeedView").then((m) => m.SocialFeedView),
  {
    ssr: false,
    loading: () => (
      <div className="fixed inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#07070A] text-[#F7F7F2]">
        <Loader2 className="h-7 w-7 animate-spin text-[#00E5FF]" />
        <span className="font-mono-tech text-xs tracking-[0.2em] uppercase text-[#9CA3AF]">
          Entering Pulse Feed...
        </span>
      </div>
    ),
  }
);

interface EncoreCutSolarAppProps {
  timetable: StageTimetable;
  initialJobs: ClipJob[];
  initialArtists: ArtistSetting[];
  initialSupercuts: SupercutRecord[];
  systemStatus: SystemStatusSnapshot;
  initialStageQr?: string;
  initialUniverseId?: string;
  initialPlanet?: string | null;
  initialMoon?: string | null;
  initialFeedTab?: FeedTab;
  initialFocusPostId?: string | null;
  enableOnboarding?: boolean;
}

const PROCESSING_STEPS = [
  "Extracting concert phone audio",
  "Identifying track & studio master",
  "Locating drop peak & stage framing",
  "Rendering 9:16 H.264 + mastered audio",
];

const COMPACT_MOON_TAB_LABELS: Partial<Record<MoonId, string>> = {
  "live-clips": "Clips & Supercut",
  approvals: "Approvals",
  "sponsors-roi": "Sponsors & ROI",
  "fan-crm": "Fan CRM",
};

function upsertJob(list: ClipJob[], incoming: ClipJob): ClipJob[] {
  const idx = list.findIndex((j) => j.job_id === incoming.job_id);
  if (idx === -1) return [incoming, ...list];
  const next = [...list];
  next[idx] = incoming;
  return next;
}

export function EncoreCutSolarApp({
  timetable,
  initialJobs,
  initialArtists,
  initialSupercuts,
  initialStageQr = "main_stage",
  initialUniverseId = DEFAULT_UNIVERSE_ID,
  initialPlanet = null,
  initialMoon = null,
  initialFeedTab,
  initialFocusPostId = null,
  enableOnboarding = false,
}: EncoreCutSolarAppProps) {
  // === SOLAR SYSTEM & MULTIVERSE NAVIGATION STATE ===
  const [manifest, setManifest] = useState<MultiverseManifest | null>(null);
  const [activeUniverseId, setActiveUniverseId] =
    useState<string>(initialUniverseId);
  const [activePlanet, setActivePlanet] = useState<string | null>(
    initialPlanet
  );
  const [activeMoon, setActiveMoon] = useState<string | null>(initialMoon);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapInitialTab, setMapInitialTab] = useState<UniverseMapTab>("system");
  const [tunerOpen, setTunerOpen] = useState(false);
  const solarEngineRef = useRef<SolarEngineHandle | null>(null);
  const [isWarping, setIsWarping] = useState(false);
  const warpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [qualityPreference, setQualityPreference] =
    useState<QualityPreference>("auto");
  const [effectiveLodTier, setEffectiveLodTier] =
    useState<EffectiveRenderMode>("high");
  const [autoSteppedDown, setAutoSteppedDown] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const qualityMenuRef = useRef<HTMLDivElement | null>(null);
  const bottomHudRef = useRef<HTMLDivElement | null>(null);
  const liveSlotRef = useRef<HTMLDivElement | null>(null);
  const helpSlotRef = useRef<HTMLDivElement | null>(null);
  const dockInnerRef = useRef<HTMLDivElement | null>(null);
  const [forceStackedHud, setForceStackedHud] = useState(false);

  useEffect(() => {
    if (!qualityOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        qualityMenuRef.current &&
        !qualityMenuRef.current.contains(e.target as Node)
      ) {
        setQualityOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [qualityOpen]);

  // Runtime safety guarantee: if the wide 3-column bottom HUD (>= 1280px) would ever
  // squeeze or touch between side pills and the centered 01-05 dock, switch cleanly to stacked.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const evaluateBottomHudFit = () => {
      if (window.innerWidth < 1280) {
        setForceStackedHud(false);
        return;
      }
      const container = bottomHudRef.current;
      const dock = dockInnerRef.current;
      if (!container || !dock) return;
      const style = window.getComputedStyle(container);
      const padX =
        (parseFloat(style.paddingLeft) || 0) +
        (parseFloat(style.paddingRight) || 0);
      const available = container.clientWidth - padX;
      const dockWidth = Math.ceil(dock.scrollWidth);
      const leftWidth = Math.ceil(
        liveSlotRef.current?.getBoundingClientRect().width ?? 0
      );
      const rightWidth = Math.ceil(
        helpSlotRef.current?.getBoundingClientRect().width ?? 0
      );
      // In a centered [1fr auto 1fr] grid, both side tracks must fit the wider side control.
      const needed = dockWidth + Math.max(leftWidth, rightWidth) * 2 + 40;
      setForceStackedHud((prev) =>
        prev ? needed + 32 > available : needed > available
      );
    };

    evaluateBottomHudFit();
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(evaluateBottomHudFit)
        : null;
    if (ro) {
      if (bottomHudRef.current) ro.observe(bottomHudRef.current);
      if (dockInnerRef.current) ro.observe(dockInnerRef.current);
      if (liveSlotRef.current) ro.observe(liveSlotRef.current);
      if (helpSlotRef.current) ro.observe(helpSlotRef.current);
    }
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(evaluateBottomHudFit)
        : null;
    if (mo) {
      if (liveSlotRef.current) {
        mo.observe(liveSlotRef.current, { childList: true, subtree: true });
      }
      if (helpSlotRef.current) {
        mo.observe(helpSlotRef.current, { childList: true, subtree: true });
      }
    }
    window.addEventListener("resize", evaluateBottomHudFit);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", evaluateBottomHudFit);
    };
  }, [activeUniverseId, manifest]);

  useEffect(() => {
    setQualityPreference(readStoredQualityPreference());
    if (
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("tune") === "1"
    ) {
      setTunerOpen(true);
    }
    let cancelled = false;
    void loadUniverseManifest().then((m) => {
      if (!cancelled && m) {
        setManifest(m);
        setActiveUniverseId((cur) =>
          m.universes.some((u) => u.id === cur) ? cur : DEFAULT_UNIVERSE_ID
        );
      }
    });
    return () => {
      cancelled = true;
      if (warpTimerRef.current) clearTimeout(warpTimerRef.current);
    };
  }, []);

  const handleQualityChange = useCallback((next: QualityPreference) => {
    setQualityPreference(next);
    setAutoSteppedDown(false);
    setQualityOpen(false);
    writeStoredQualityPreference(next);
  }, []);

  const handleEffectiveTierChange = useCallback(
    (tier: EffectiveRenderMode, steppedDown?: boolean) => {
      setEffectiveLodTier(tier);
      if (steppedDown) setAutoSteppedDown(true);
    },
    []
  );
  const [feedInitialTab, setFeedInitialTab] = useState<FeedTab>(
    initialFeedTab ?? (initialMoon === "following" ? "following" : "foryou")
  );
  const [feedFocusPostId, setFeedFocusPostId] = useState<string | null>(
    initialFocusPostId
  );
  const [feedOpenComposer, setFeedOpenComposer] = useState<boolean>(
    initialMoon === "post-reel"
  );
  const [feedPostCount, setFeedPostCount] = useState<number | null>(null);
  const [quickPublishCaption, setQuickPublishCaption] = useState("");
  const [quickPublishing, setQuickPublishing] = useState(false);
  const [quickPublishedByJob, setQuickPublishedByJob] = useState<
    Record<string, string>
  >({});
  const [quickPublishError, setQuickPublishError] = useState<string | null>(
    null
  );

  // === REALTIME WAR ROOM & JOB STATE ===
  const [jobs, setJobs] = useState<ClipJob[]>(initialJobs);
  const [artists, setArtists] = useState<ArtistSetting[]>(initialArtists);
  const [supercuts, setSupercuts] =
    useState<SupercutRecord[]>(initialSupercuts);

  // === CAPTURE & AUDIO STUDIO STATE ===
  const [stageQr, setStageQr] = useState(initialStageQr);
  const [selectedSlotId, setSelectedSlotId] = useState<string>(
    () =>
      timetable.slots.find((s) => s.stage_qr === initialStageQr)?.id ??
      timetable.slots[0]?.id ??
      "slot_coldplay_viva"
  );
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [uploadedPreviewUrl, setUploadedPreviewUrl] = useState<string | null>(
    null
  );
  const [previewDurationSec, setPreviewDurationSec] = useState<number | null>(
    14
  );
  const [isDragOver, setIsDragOver] = useState(false);

  const [audioMode, setAudioMode] = useState<"replace" | "eq_master">(
    "replace"
  );
  const [crowdBedPct, setCrowdBedPct] = useState(14);
  const [selectedCatalogTrack, setSelectedCatalogTrack] =
    useState<SelectedCatalogTrack | null>(null);
  const [studioAudioFile, setStudioAudioFile] = useState<File | null>(null);
  const [studioAudioPreviewUrl, setStudioAudioPreviewUrl] = useState<
    string | null
  >(null);
  const [contact, setContact] = useState("+40722123456");
  const [ugcConsent, setUgcConsent] = useState(true);

  // === RENDER & CINEMA STATE ===
  const [isRendering, setIsRendering] = useState(false);
  const [liveRenderJob, setLiveRenderJob] = useState<ClipJob | null>(null);
  const [processingStage, setProcessingStage] = useState(0);
  const [renderElapsedSec, setRenderElapsedSec] = useState(0);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [activeCinemaJobId, setActiveCinemaJobId] = useState<string | null>(
    () =>
      initialJobs.find(
        (j) =>
          !j.meta?.rejected &&
          j.outputs.rendered_reel_url &&
          j.status !== "failed"
      )?.job_id ?? null
  );
  const [fallbackArmed, setFallbackArmed] = useState(false);

  // === WAR ROOM FILTERS & MODALS ===
  const [artistFilter, setArtistFilter] = useState("ALL");
  const [sponsorFilter, setSponsorFilter] = useState("ALL");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [stitching, setStitching] = useState(false);
  const [stitchError, setStitchError] = useState<string | null>(null);
  const [activeSupercut, setActiveSupercut] = useState<SupercutRecord | null>(
    null
  );
  const [inspectedJob, setInspectedJob] = useState<ClipJob | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  // === LIVE WEB AUDIO REACTIVITY HOOK TO CENTRAL SONIC STAR (REF-BASED, ZERO 60FPS RE-RENDERS) ===
  const [liveAudioEl, setLiveAudioEl] = useState<HTMLMediaElement | null>(null);
  const [liveAudioPlaying, setLiveAudioPlaying] = useState(false);
  const labAudioEnergyRef = useRef<number>(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const studioAudioInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isRenderingRef = useRef(false);
  isRenderingRef.current = isRendering;

  // Clean blob URL lifecycle for uploaded video preview (zero memory leaks)
  useEffect(() => {
    if (uploadedFiles.length === 0) {
      setUploadedPreviewUrl(null);
      setPreviewDurationSec(14);
      return;
    }
    const url = URL.createObjectURL(uploadedFiles[0]);
    setUploadedPreviewUrl(url);
    setPreviewDurationSec(null);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [uploadedFiles]);

  // Clean blob URL lifecycle for optional full studio audio upload
  useEffect(() => {
    if (!studioAudioFile) {
      setStudioAudioPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(studioAudioFile);
    setStudioAudioPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [studioAudioFile]);

  const activeStage = useMemo(
    () =>
      timetable.stages.find((s) => s.stage_qr === stageQr) ??
      timetable.stages[0],
    [stageQr, timetable.stages]
  );

  const activeSlot = useMemo(
    () =>
      timetable.slots.find((s) => s.id === selectedSlotId) ??
      timetable.slots.find((s) => s.stage_qr === stageQr) ??
      timetable.slots[0],
    [selectedSlotId, stageQr, timetable.slots]
  );

  const activePreviewVideoSrc = useMemo(() => {
    if (uploadedPreviewUrl) return uploadedPreviewUrl;
    if (activeSlot?.sample_raw_filename) {
      return `/api/media/raw/${activeSlot.sample_raw_filename}`;
    }
    return "/api/media/raw/coldplay-viva-la-vida-raw.mp4";
  }, [activeSlot, uploadedPreviewUrl]);

  const activeStudioPreviewSrc = useMemo(() => {
    if (studioAudioPreviewUrl) {
      return studioAudioPreviewUrl;
    }
    if (selectedCatalogTrack?.preview_url) {
      return selectedCatalogTrack.preview_url;
    }
    if (activeSlot?.preview_filename) {
      return `/api/media/previews/${activeSlot.preview_filename}`;
    }
    return "/api/media/previews/coldplay-viva-la-vida.mp3";
  }, [activeSlot, selectedCatalogTrack, studioAudioPreviewUrl]);

  const activeJobs = useMemo(
    () => jobs.filter((j) => !j.meta?.rejected),
    [jobs]
  );

  const playableJobs = useMemo(
    () =>
      activeJobs.filter(
        (j) =>
          Boolean(j.outputs.rendered_reel_url) &&
          j.status !== "failed" &&
          j.status !== "processing"
      ),
    [activeJobs]
  );

  const activeCinemaJob = useMemo(
    () =>
      playableJobs.find((j) => j.job_id === activeCinemaJobId) ??
      playableJobs[0] ??
      null,
    [activeCinemaJobId, playableJobs]
  );

  // Reset stale quick-publish errors & draft caption whenever the user switches Cinema reels
  useEffect(() => {
    setQuickPublishError(null);
    setQuickPublishCaption("");
  }, [activeCinemaJob?.job_id]);

  const pendingReviewCount = useMemo(
    () =>
      activeJobs.filter(
        (j) =>
          j.status !== "processing" &&
          j.status !== "failed" &&
          (j.status === "needs_review" ||
            j.outputs.artist_approval === "pending_review")
      ).length,
    [activeJobs]
  );

  const optedInCount = useMemo(
    () =>
      activeJobs.filter(
        (j) =>
          j.status !== "failed" &&
          j.fan.ugc_consent &&
          Boolean(j.fan.contact.trim())
      ).length,
    [activeJobs]
  );

  // === LIVE SSE SUBSCRIPTION (ACTIVE ON WAR ROOM, DURING RENDERING, OR WHILE AWAITING ARTIST APPROVAL) ===
  const needsLiveApprovalStream = activeCinemaJob?.status === "needs_review";
  useEffect(() => {
    const shouldStream =
      activePlanet === "war-room" || isRendering || needsLiveApprovalStream;
    if (!shouldStream) {
      return;
    }

    let closed = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const closeStream = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (es) {
        es.close();
        es = null;
      }
    };

    const connect = () => {
      if (closed || document.visibilityState === "hidden") return;
      closeStream();
      es = new EventSource("/api/events/stream?v=2");
      es.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as {
            type: string;
            payload?: unknown;
          };
          if (msg.type === "connected" || msg.type === "ping") {
            return;
          } else if (
            (msg.type === "job:insert" ||
              msg.type === "job:update" ||
              msg.type === "job:created" ||
              msg.type === "job:updated") &&
            msg.payload
          ) {
            const job = msg.payload as ClipJob;
            setJobs((prev) => upsertJob(prev, job));
            setInspectedJob((cur) =>
              cur?.job_id === job.job_id ? job : cur
            );
            if (isRenderingRef.current) {
              setLiveRenderJob(job);
            }
          } else if (
            (msg.type === "artist:update" || msg.type === "artist:updated") &&
            msg.payload
          ) {
            const updated = msg.payload as ArtistSetting;
            if (updated?.artist) {
              setArtists((prev) => {
                const idx = prev.findIndex(
                  (a) => a.artist.toLowerCase() === updated.artist.toLowerCase()
                );
                if (idx === -1) return [...prev, updated];
                const next = [...prev];
                next[idx] = updated;
                return next;
              });
            }
          } else if (msg.type === "supercut:created" && msg.payload) {
            const sc = msg.payload as SupercutRecord;
            setSupercuts((prev) => [
              sc,
              ...prev.filter((item) => item.supercut_id !== sc.supercut_id),
            ]);
          }
        } catch {
          // Ignore malformed event
        }
      };
      es.onerror = () => {
        closeStream();
        if (!closed && document.visibilityState === "visible") {
          reconnectTimer = setTimeout(connect, 2500);
        }
      };
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        closeStream();
      } else {
        connect();
      }
    };

    connect();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", closeStream);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", closeStream);
      closeStream();
    };
  }, [activePlanet, isRendering, needsLiveApprovalStream]);

  // === STEP BACK ONE LEVEL (MOON -> PLANET -> SOLAR SYSTEM) ===
  const syncUniverseUrl = useCallback(
    (uId: string, planetId: string | null, moonId?: string | null) => {
      if (typeof window === "undefined") return;
      const basePath = window.location.pathname || "/";
      if (uId === DEFAULT_UNIVERSE_ID && !planetId) {
        if (window.location.search) {
          window.history.replaceState({}, "", basePath);
        }
        return;
      }
      const params = new URLSearchParams();
      if (uId !== DEFAULT_UNIVERSE_ID) {
        params.set("universe", uId);
      }
      if (planetId) {
        params.set("planet", planetId);
      }
      if (moonId) {
        params.set("moon", moonId);
      }
      const qs = params.toString();
      window.history.replaceState({}, "", qs ? `${basePath}?${qs}` : basePath);
    },
    []
  );

  const handleStepBack = useCallback(() => {
    if (activeMoon) {
      setActiveMoon(null);
      syncUniverseUrl(activeUniverseId, activePlanet, null);
    } else if (activePlanet) {
      setActivePlanet(null);
      syncUniverseUrl(activeUniverseId, null, null);
    }
  }, [activeMoon, activePlanet, activeUniverseId, syncUniverseUrl]);

  const resolveFallbackReel = useCallback(() => {
    const match =
      playableJobs.find((j) => j.fan.stage_qr === stageQr) ?? playableJobs[0];
    if (!match) return;
    abortRef.current?.abort();
    setIsRendering(false);
    setActiveUniverseId(DEFAULT_UNIVERSE_ID);
    setActiveCinemaJobId(match.job_id);
    setActivePlanet("cinema");
    setActiveMoon("watch-ab");
    syncUniverseUrl(DEFAULT_UNIVERSE_ID, "cinema", "watch-ab");
  }, [playableJobs, stageQr, syncUniverseUrl]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[data-tour-overlay="true"]')) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        Boolean(target) &&
        (target?.tagName === "INPUT" ||
          target?.tagName === "TEXTAREA" ||
          target?.tagName === "SELECT" ||
          Boolean(target?.isContentEditable));

      if (
        !e.repeat &&
        !isTyping &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "m"
      ) {
        if (activeUniverseId === DEFAULT_UNIVERSE_ID && activePlanet === "feed") {
          return;
        }
        e.preventDefault();
        setQualityOpen(false);
        setMapInitialTab("system");
        setMapOpen((prev) => !prev);
        return;
      }

      if (
        !e.repeat &&
        !isTyping &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.shiftKey &&
        e.key.toLowerCase() === "v"
      ) {
        e.preventDefault();
        setTunerOpen((prev) => !prev);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFallbackArmed((prev) => {
          const next = !prev;
          if (next) resolveFallbackReel();
          return next;
        });
        return;
      }

      if (e.key === "Escape") {
        if (
          document.fullscreenElement ||
          (document as Document & { webkitFullscreenElement?: Element | null })
            .webkitFullscreenElement ||
          document.querySelector(".encorecut-video-stage-fs") ||
          document.querySelector('[data-live-concerts-popover="true"]')
        ) {
          return;
        }
        if (qualityOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setQualityOpen(false);
          return;
        }
        if (tunerOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setTunerOpen(false);
          return;
        }
        if (mapOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setMapOpen(false);
          return;
        }
        if (activeUniverseId === DEFAULT_UNIVERSE_ID && activePlanet === "feed") {
          return;
        }
        if (qrOpen) {
          setQrOpen(false);
          return;
        }
        if (inspectedJob) {
          setInspectedJob(null);
          return;
        }
        if (activeSupercut) {
          setActiveSupercut(null);
          return;
        }
        handleStepBack();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    activePlanet,
    activeSupercut,
    activeUniverseId,
    handleStepBack,
    inspectedJob,
    mapOpen,
    qrOpen,
    qualityOpen,
    resolveFallbackReel,
    tunerOpen,
  ]);

  useEffect(() => {
    if (!isRendering) {
      setRenderElapsedSec(0);
      return;
    }
    setProcessingStage(0);
    setRenderElapsedSec(0);
    const start = Date.now();
    const interval = setInterval(() => {
      const elapsed = (Date.now() - start) / 1000;
      setRenderElapsedSec(elapsed);
      setProcessingStage(
        Math.min(PROCESSING_STEPS.length - 1, Math.floor(elapsed / 1.4))
      );
    }, 250);
    return () => clearInterval(interval);
  }, [isRendering]);

  const handleAudioSourceChange = useCallback(
    (el: HTMLMediaElement | null, playing: boolean) => {
      setLiveAudioEl(el);
      setLiveAudioPlaying(playing);
    },
    []
  );

  // === NAVIGATION HANDLERS ===
  const clearFeedUrlParams = useCallback(() => {
    if (
      typeof window !== "undefined" &&
      (window.location.search.includes("planet=feed") ||
        window.location.search.includes("post=") ||
        window.location.search.includes("tab=") ||
        window.location.search.includes("moon="))
    ) {
      const basePath = window.location.pathname || "/";
      window.history.replaceState({}, "", basePath);
    }
  }, []);

  const syncFeedUrl = useCallback(
    (opts: { tab?: FeedTab; moon?: MoonId | null; postId?: string | null }) => {
      if (typeof window === "undefined") return;
      const params = new URLSearchParams();
      params.set("planet", "feed");
      if (opts.postId) {
        params.set("post", opts.postId);
      } else if (opts.moon === "post-reel") {
        params.set("moon", "post-reel");
      } else if (opts.tab === "following" || opts.moon === "following") {
        params.set("tab", "following");
      } else if (opts.tab === "trending") {
        params.set("tab", "trending");
      }
      const basePath = window.location.pathname || "/";
      window.history.replaceState({}, "", `${basePath}?${params.toString()}`);
    },
    []
  );

  const handleSelectPlanet = useCallback(
    (planet: string | null) => {
      if (activeUniverseId === DEFAULT_UNIVERSE_ID && planet === "feed") {
        setFeedInitialTab("foryou");
        setFeedFocusPostId(null);
        setFeedOpenComposer(false);
        setActivePlanet("feed");
        setActiveMoon("for-you");
        syncFeedUrl({ tab: "foryou", moon: "for-you" });
        return;
      }
      clearFeedUrlParams();
      setActivePlanet(planet);
      setActiveMoon(null);
      syncUniverseUrl(activeUniverseId, planet, null);
    },
    [activeUniverseId, clearFeedUrlParams, syncFeedUrl, syncUniverseUrl]
  );

  const handleSelectMoon = useCallback(
    (planet: string, moon: string) => {
      if (activeUniverseId === DEFAULT_UNIVERSE_ID && planet === "feed") {
        const nextTab: FeedTab = moon === "following" ? "following" : "foryou";
        setFeedInitialTab(nextTab);
        setFeedFocusPostId(null);
        setFeedOpenComposer(moon === "post-reel");
        setActivePlanet("feed");
        setActiveMoon(moon);
        syncFeedUrl({ tab: nextTab, moon: moon as MoonId });
        return;
      }
      clearFeedUrlParams();
      setActivePlanet(planet);
      setActiveMoon(moon);
      syncUniverseUrl(activeUniverseId, planet, moon);
    },
    [activeUniverseId, clearFeedUrlParams, syncFeedUrl, syncUniverseUrl]
  );

  const handleWarpToUniverse = useCallback(
    (targetUniverseId: string, targetPlanetId?: string | null) => {
      if (targetUniverseId === activeUniverseId) {
        if (targetPlanetId !== undefined) {
          handleSelectPlanet(targetPlanetId);
        }
        return;
      }
      if (warpTimerRef.current) clearTimeout(warpTimerRef.current);
      setIsWarping(true);
      warpTimerRef.current = setTimeout(() => {
        setActiveUniverseId(targetUniverseId);
        setActivePlanet(targetPlanetId ?? null);
        setActiveMoon(null);
        syncUniverseUrl(targetUniverseId, targetPlanetId ?? null, null);
        warpTimerRef.current = setTimeout(() => {
          setIsWarping(false);
        }, 220);
      }, 170);
    },
    [activeUniverseId, handleSelectPlanet, syncUniverseUrl]
  );

  const handleBackFromFeed = useCallback(() => {
    setActivePlanet(null);
    setActiveMoon(null);
    setFeedFocusPostId(null);
    setFeedOpenComposer(false);
    clearFeedUrlParams();
  }, [clearFeedUrlParams]);

  // Direct station navigation callback for the interactive spotlight guide
  const handleTourNavigate = useCallback(
    (planetId: TourPlanetId, moonId?: string | null) => {
      setMapOpen(false);
      setQrOpen(false);
      setQualityOpen(false);
      setInspectedJob(null);
      setActiveSupercut(null);
      if (activeUniverseId !== DEFAULT_UNIVERSE_ID) {
        setActiveUniverseId(DEFAULT_UNIVERSE_ID);
      }
      if (!planetId) {
        setActivePlanet(null);
        setActiveMoon(null);
        setFeedFocusPostId(null);
        setFeedOpenComposer(false);
        clearFeedUrlParams();
        syncUniverseUrl(DEFAULT_UNIVERSE_ID, null, null);
        return;
      }
      if (planetId === "feed") {
        const nextMoon = moonId ?? "for-you";
        const nextTab: FeedTab =
          nextMoon === "following" ? "following" : "foryou";
        setFeedInitialTab(nextTab);
        setFeedFocusPostId(null);
        setFeedOpenComposer(false);
        setActivePlanet("feed");
        setActiveMoon(nextMoon);
        syncFeedUrl({ tab: nextTab, moon: nextMoon as MoonId });
        return;
      }
      clearFeedUrlParams();
      const defaultMoon =
        moonId ?? getPlanetConfig(planetId as PlanetId)?.moons[0]?.id ?? null;
      setActivePlanet(planetId);
      setActiveMoon(defaultMoon);
      syncUniverseUrl(DEFAULT_UNIVERSE_ID, planetId, defaultMoon);
    },
    [activeUniverseId, clearFeedUrlParams, syncFeedUrl, syncUniverseUrl]
  );

  const handleQuickPublishToFeed = async (job: ClipJob) => {
    setQuickPublishing(true);
    setQuickPublishError(null);
    try {
      const res = await fetch("/api/social/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: job.job_id,
          caption: quickPublishCaption.trim(),
          audioModeBadge:
            job.meta?.audio_mode === "eq_master" ? "RAW MIC" : "STUDIO MASTER",
        }),
      });
      const data = (await res.json()) as {
        post?: { id: string };
        error?: string;
      };
      if (!res.ok || !data.post) {
        throw new Error(data.error || "Could not publish to Pulse Feed.");
      }
      const publishedPostId = data.post.id;
      setQuickPublishedByJob((prev) => ({
        ...prev,
        [job.job_id]: publishedPostId,
      }));
      setJobs((prev) =>
        prev.map((j) =>
          j.job_id === job.job_id
            ? {
                ...j,
                meta: { ...(j.meta ?? {}), social_post_id: publishedPostId },
              }
            : j
        )
      );
      setQuickPublishCaption("");
      setFeedPostCount((c) => (c !== null ? c + 1 : null));
    } catch (err) {
      setQuickPublishError(
        err instanceof Error ? err.message : "Could not publish to Pulse Feed."
      );
    } finally {
      setQuickPublishing(false);
    }
  };

  const handleOpenPostInFeed = useCallback(
    (postId: string) => {
      setFeedInitialTab("foryou");
      setFeedOpenComposer(false);
      setFeedFocusPostId(postId);
      setActivePlanet("feed");
      setActiveMoon("for-you");
      syncFeedUrl({ postId });
    },
    [syncFeedUrl]
  );

  // === STAGE & SLOT HANDLERS ===
  const handleSelectSlot = (slotId: string, nextStageQr: string) => {
    setSelectedSlotId(slotId);
    setStageQr(nextStageQr);
    setUploadedFiles([]);
    setSelectedCatalogTrack(null);
    setStudioAudioFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setRenderError(null);
  };

  const handleFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const validVideos = Array.from(files).filter(
      (f) =>
        f.type.startsWith("video/") ||
        /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(f.name)
    );
    if (validVideos.length === 0) {
      setRenderError("Please select a video file (MP4, MOV, or WebM).");
      return;
    }
    setUploadedFiles(validVideos.slice(0, 3));
    setRenderError(null);
  };

  // === REAL SERVER-SIDE FFMPEG RENDER ===
  const handleRenderClip = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setRenderError(null);

    if (!ugcConsent) {
      setRenderError("Please confirm clip clearance to generate your reel.");
      return;
    }

    const cleanContact = contact.trim();
    const inferredChannel: "whatsapp" | "email" = cleanContact.includes("@")
      ? "email"
      : "whatsapp";

    setActiveUniverseId(DEFAULT_UNIVERSE_ID);
    setActivePlanet("cinema");
    setActiveMoon("watch-ab");
    syncUniverseUrl(DEFAULT_UNIVERSE_ID, "cinema", "watch-ab");
    setLiveRenderJob(null);
    setIsRendering(true);

    if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
    const controller = new AbortController();
    abortRef.current = controller;

    if (fallbackArmed) {
      fallbackTimerRef.current = setTimeout(() => {
        resolveFallbackReel();
      }, 12_000);
    }

    try {
      const fd = new FormData();
      fd.set("stage_qr", stageQr);
      fd.set("contact", cleanContact);
      fd.set("channel", inferredChannel);
      fd.set("ugc_consent", "true");
      fd.set("audio_mode", audioMode);
      fd.set("crowd_bed_pct", String(crowdBedPct));
      fd.set("audio_mastering", "true");

      if (selectedCatalogTrack) {
        fd.set("override_artist", selectedCatalogTrack.artist);
        fd.set("override_track_title", selectedCatalogTrack.track_title);
        fd.set("override_preview_url", selectedCatalogTrack.preview_url);
        if (selectedCatalogTrack.album_cover_medium) {
          fd.set(
            "override_cover_medium",
            selectedCatalogTrack.album_cover_medium
          );
        }
        if (selectedCatalogTrack.album_cover_xl) {
          fd.set("override_cover_xl", selectedCatalogTrack.album_cover_xl);
        }
        if (selectedCatalogTrack.stream_url) {
          fd.set("override_stream_url", selectedCatalogTrack.stream_url);
        }
      }

      if (uploadedFiles.length > 0) {
        for (const f of uploadedFiles) {
          fd.append("files", f);
        }
      } else {
        fd.set("sample_slot_id", selectedSlotId);
      }

      if (studioAudioFile) {
        fd.set("studio_audio", studioAudioFile);
      }

      const res = await fetch("/api/clips", {
        method: "POST",
        body: fd,
        signal: controller.signal,
      });

      const payload = (await res.json()) as {
        job?: ClipJob;
        error?: string;
      };
      if (!res.ok || !payload.job) {
        throw new Error(payload.error || `Render failed (${res.status})`);
      }

      if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
      setJobs((prev) => upsertJob(prev, payload.job!));
      setActiveCinemaJobId(payload.job.job_id);
      setLiveRenderJob(null);
      setIsRendering(false);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
      setLiveRenderJob(null);
      setIsRendering(false);
      setRenderError(
        err instanceof Error ? err.message : "Could not render clip."
      );
    }
  };

  // === WAR ROOM HANDLERS ===
  const warRoomArtists = useMemo(() => {
    const map = new Map<string, string>();
    for (const j of activeJobs) {
      const name = j.audio_match.artist.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!map.has(key)) map.set(key, name);
    }
    return ["ALL", ...Array.from(map.values())];
  }, [activeJobs]);

  const warRoomSponsors = useMemo(() => {
    const s = new Set<string>();
    for (const j of activeJobs) {
      for (const sp of j.video_analysis.detected_sponsors) s.add(sp.brand);
    }
    return ["ALL", ...Array.from(s)];
  }, [activeJobs]);

  const filteredWarRoomJobs = useMemo(() => {
    return activeJobs
      .filter((j) => {
        if (
          artistFilter !== "ALL" &&
          j.audio_match.artist.trim().toLowerCase() !==
            artistFilter.trim().toLowerCase()
        ) {
          return false;
        }
        if (
          sponsorFilter !== "ALL" &&
          !j.video_analysis.detected_sponsors.some(
            (s) => s.brand === sponsorFilter
          )
        ) {
          return false;
        }
        return true;
      })
      .sort(
        (a, b) => b.video_analysis.viral_score - a.video_analysis.viral_score
      );
  }, [activeJobs, artistFilter, sponsorFilter]);

  const selectedJobs = useMemo(
    () => activeJobs.filter((j) => selectedIds.includes(j.job_id)),
    [activeJobs, selectedIds]
  );

  const selectedTrackKey = useMemo(() => {
    if (selectedJobs.length === 0) return null;
    const keys = new Set(
      selectedJobs.map(
        (j) =>
          `${j.audio_match.artist.toLowerCase()}::${j.audio_match.track_title.toLowerCase()}`
      )
    );
    return keys.size === 1 ? Array.from(keys)[0] : "MISMATCH";
  }, [selectedJobs]);

  const canStitch =
    selectedJobs.length >= 2 &&
    selectedJobs.length <= 5 &&
    selectedTrackKey !== "MISMATCH";

  const toggleSelectClip = (jobId: string) => {
    const target = activeJobs.find((j) => j.job_id === jobId);
    if (
      !target ||
      target.status === "processing" ||
      target.status === "failed" ||
      !target.outputs.rendered_reel_url
    ) {
      return;
    }
    setStitchError(null);
    setSelectedIds((prev) =>
      prev.includes(jobId)
        ? prev.filter((id) => id !== jobId)
        : prev.length >= 5
          ? prev
          : [...prev, jobId]
    );
  };

  const handleStitchSupercut = async () => {
    if (!canStitch) return;
    setStitching(true);
    setStitchError(null);
    try {
      const res = await fetch("/api/supercut", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_ids: selectedIds }),
      });
      const data = (await res.json()) as {
        supercut?: SupercutRecord;
        error?: string;
      };
      if (!res.ok || !data.supercut) {
        throw new Error(data.error || "Supercut failed.");
      }
      setSupercuts((prev) => [data.supercut!, ...prev]);
      setActiveSupercut(data.supercut);
      setSelectedIds([]);
    } catch (err) {
      setStitchError(err instanceof Error ? err.message : "Supercut failed.");
    } finally {
      setStitching(false);
    }
  };

  const handleToggleArtistReview = async (artist: string, nextVal: boolean) => {
    const res = await fetch("/api/artists", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist, manual_review_required: nextVal }),
    });
    // Non-OK responses must throw so the caller's error banner can show them —
    // silently ignoring left the operator thinking the toggle did nothing.
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error ?? "Action failed");
    }
    const data = (await res.json()) as {
      artist?: ArtistSetting;
      setting?: ArtistSetting;
    };
    const updated = data.artist ?? data.setting;
    if (!updated?.artist) return;
    setArtists((prev) => {
      const idx = prev.findIndex(
        (a) => a.artist.toLowerCase() === updated.artist.toLowerCase()
      );
      if (idx === -1) return [...prev, updated];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  };

  const handleModerationAction = async (
    jobId: string,
    action: "approve" | "reject"
  ) => {
    const res = await fetch(`/api/clips/${encodeURIComponent(jobId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) {
      // Surface failures (500 / vanished job / network JSON error) to the caller,
      // whose try/catch renders the error banner in the War Room.
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error ?? "Action failed");
    }
    const data = (await res.json()) as { job: ClipJob };
    setJobs((prev) => upsertJob(prev, data.job));
    if (action === "reject") {
      setSelectedIds((prev) => prev.filter((id) => id !== jobId));
    }
  };

  const planetBadges = useMemo(
    () => ({
      capture:
        uploadedFiles.length > 0
          ? `${uploadedFiles.length} CLIP`
          : selectedCatalogTrack
            ? "CUSTOM"
            : audioMode === "eq_master"
              ? "EQ"
              : undefined,
      cinema: isRendering
        ? "RENDER"
        : activeCinemaJob
          ? `${playableJobs.length} READY`
          : undefined,
      "war-room":
        pendingReviewCount > 0
          ? `${pendingReviewCount} REVIEW`
          : `${activeJobs.length} CLIPS`,
      feed: feedPostCount !== null ? `${feedPostCount} REELS` : "LIVE",
    }),
    [
      activeCinemaJob,
      activeJobs.length,
      audioMode,
      feedPostCount,
      isRendering,
      pendingReviewCount,
      playableJobs.length,
      selectedCatalogTrack,
      uploadedFiles.length,
    ]
  );

  const moonBadges = useMemo(
    () => ({
      "live-clips": String(activeJobs.length),
      approvals: pendingReviewCount > 0 ? String(pendingReviewCount) : "0",
      "fan-crm": String(optedInCount),
      "watch-ab": isRendering ? "LIVE" : activeCinemaJob ? "PLAY" : undefined,
    }),
    [
      activeCinemaJob,
      activeJobs.length,
      isRendering,
      optedInCount,
      pendingReviewCount,
    ]
  );

  const activeUniverseEntry = useMemo(
    () => getUniverseFromManifest(manifest, activeUniverseId),
    [manifest, activeUniverseId]
  );

  const activeUniversePlanets: DynamicPlanetDescriptor[] = useMemo(() => {
    if (activeUniverseId === DEFAULT_UNIVERSE_ID) {
      const manifestById = new Map(
        (activeUniverseEntry?.planets ?? []).map((mp) => [mp.id, mp])
      );
      // Merge offline planet-forge manifest properties (orbitAngle, bodyClass, rings, atmosphere) onto core descriptors
      const core = getDefaultCoreDescriptors().map((base) => {
        const mp = manifestById.get(base.id);
        if (!mp) return base;
        return {
          ...base,
          importance: mp.importance,
          bodyClass: mp.bodyClass,
          styleMode: mp.styleMode,
          seed: mp.seed,
          atmosphereColor: mp.atmosphereColor,
          atmosphereDensity: mp.atmosphereDensity,
          hasClouds: mp.hasClouds,
          hasRings: mp.hasRings,
          initialAngle: (mp.orbitAngle * Math.PI) / 180,
          axialTilt: (mp.axialTilt * Math.PI) / 180,
          spriteUrl: mp.sprite || base.spriteUrl,
        };
      });
      const audioLabEntry = manifestById.get("audio-lab");
      if (audioLabEntry) {
        core.push({
          id: audioLabEntry.id,
          universeId: DEFAULT_UNIVERSE_ID,
          code: "05",
          label: audioLabEntry.name,
          subtitle: getPlanetSummary(audioLabEntry),
          route: audioLabEntry.route,
          importance: audioLabEntry.importance,
          bodyClass: audioLabEntry.bodyClass,
          styleMode: audioLabEntry.styleMode,
          seed: audioLabEntry.seed,
          accent: "#00E5FF",
          atmosphereColor: audioLabEntry.atmosphereColor,
          atmosphereDensity: audioLabEntry.atmosphereDensity,
          hasClouds: audioLabEntry.hasClouds,
          hasRings: audioLabEntry.hasRings,
          orbitRadius: 17.6,
          radius: 1.06,
          initialAngle: (audioLabEntry.orbitAngle * Math.PI) / 180,
          orbitSpeed: 0.015,
          orbitTilt: -0.05,
          axialTilt: (audioLabEntry.axialTilt * Math.PI) / 180,
          spriteUrl:
            audioLabEntry.sprite ||
            getPlanetSpriteUrl("audio-lab", DEFAULT_UNIVERSE_ID),
          moons: audioLabEntry.moons.map((m, mi) => ({
            id: m.id,
            planetId: audioLabEntry.id,
            label: m.name,
            shortTag: `05${String.fromCharCode(65 + mi)}`,
            subtitle: "Studio stems & catalog search",
            accent: m.color || "#00E5FF",
            orbitRadius: m.orbitRadius,
            radius: m.radiusScale,
            angleOffset: (m.orbitAngle * Math.PI) / 180,
            orbitSpeed: 0.22 - mi * 0.04,
            inclination: mi % 2 === 0 ? 0.14 : -0.14,
          })),
        });
      } else {
        core.push({
          id: "audio-lab",
          universeId: DEFAULT_UNIVERSE_ID,
          code: "05",
          label: "AUDIO LAB",
          subtitle: "30s studio catalog previews & acoustic phase-lock",
          route: "/?planet=audio-lab",
          importance: "secondary",
          bodyClass: "earth-like",
          styleMode: "hubble-vivid",
          seed: 518291,
          accent: "#00E5FF",
          atmosphereColor: "#00E5FF",
          atmosphereDensity: 0.92,
          hasClouds: true,
          hasRings: false,
          orbitRadius: 17.6,
          radius: 1.06,
          initialAngle: (342 * Math.PI) / 180,
          orbitSpeed: 0.015,
          orbitTilt: -0.05,
          axialTilt: (14.8 * Math.PI) / 180,
          spriteUrl: getPlanetSpriteUrl("audio-lab", DEFAULT_UNIVERSE_ID),
          moons: [
            {
              id: "studio-sync",
              planetId: "audio-lab",
              label: "Studio Sync",
              shortTag: "05A",
              subtitle: "Studio stems & catalog search",
              accent: "#00E5FF",
              orbitRadius: 2.3,
              radius: 0.24,
              angleOffset: (60 * Math.PI) / 180,
              orbitSpeed: 0.22,
              inclination: 0.14,
            },
            {
              id: "deezer-vault",
              planetId: "audio-lab",
              label: "Deezer Vault",
              shortTag: "05B",
              subtitle: "Studio stems & catalog search",
              accent: "#D9FF00",
              orbitRadius: 3.1,
              radius: 0.22,
              angleOffset: (240 * Math.PI) / 180,
              orbitSpeed: 0.18,
              inclination: -0.14,
            },
          ],
        });
      }
      return core;
    }
    if (activeUniverseEntry) {
      return buildUniversePlanetDescriptors(activeUniverseEntry);
    }
    return [];
  }, [activeUniverseId, activeUniverseEntry]);

  const isCoreWorkspacePlanet =
    activeUniverseId === DEFAULT_UNIVERSE_ID &&
    (activePlanet === "capture" ||
      activePlanet === "cinema" ||
      activePlanet === "war-room" ||
      activePlanet === "feed");

  const activePlanetCfg =
    isCoreWorkspacePlanet && activePlanet
      ? getPlanetConfig(activePlanet as PlanetId)
      : null;
  const activeMoonCfg =
    activePlanetCfg && activeMoon
      ? getMoonConfig(activePlanetCfg.id, activeMoon as MoonId)
      : null;

  const activeDynamicPlanet = useMemo(
    () =>
      activePlanet
        ? activeUniversePlanets.find((p) => p.id === activePlanet) ?? null
        : null,
    [activePlanet, activeUniversePlanets]
  );

  const activeManifestPlanet = useMemo(
    () =>
      activePlanet && activeUniverseEntry
        ? activeUniverseEntry.planets.find((p) => p.id === activePlanet) ?? null
        : null,
    [activePlanet, activeUniverseEntry]
  );

  const activeDynamicMoon = useMemo(
    () =>
      activeDynamicPlanet && activeMoon
        ? activeDynamicPlanet.moons.find((m) => m.id === activeMoon) ?? null
        : null,
    [activeDynamicPlanet, activeMoon]
  );

  const detectedArtist =
    selectedCatalogTrack?.artist ?? activeSlot?.artist ?? "Coldplay";
  const detectedTrack =
    selectedCatalogTrack?.track_title ?? activeSlot?.track_title ?? "Viva La Vida";

  const isCaptureWorkspace =
    isCoreWorkspacePlanet &&
    (activeMoon === "sample-clips" || activeMoon === "upload-video");
  const isFeedOpen =
    activeUniverseId === DEFAULT_UNIVERSE_ID && activePlanet === "feed";
  const showExplorerDrawer =
    !isFeedOpen && Boolean(activeDynamicPlanet) && !isCoreWorkspacePlanet;
  const hasRightDrawerOpen = Boolean(activeMoonCfg) || showExplorerDrawer;

  const outboundConnections = useMemo(() => {
    if (!manifest || !activeDynamicPlanet) return [];
    return (manifest.connections ?? [])
      .map((conn) => {
        if (
          conn.fromUniverse === activeUniverseId &&
          conn.fromPlanet === activeDynamicPlanet.id
        ) {
          return {
            id: conn.id,
            label: conn.label,
            color: conn.color,
            targetUniverse: conn.toUniverse,
            targetPlanet: conn.toPlanet,
          };
        }
        if (
          conn.bidirectional &&
          conn.toUniverse === activeUniverseId &&
          conn.toPlanet === activeDynamicPlanet.id
        ) {
          return {
            id: conn.id,
            label: conn.label,
            color: conn.color,
            targetUniverse: conn.fromUniverse,
            targetPlanet: conn.fromPlanet,
          };
        }
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [manifest, activeUniverseId, activeDynamicPlanet]);

  const activeQualityDesktopLabel =
    qualityPreference === "auto"
      ? `AUTO · ${effectiveLodTier === "medium" ? "MEDIUM" : effectiveLodTier.toUpperCase()}`
      : qualityPreference.toUpperCase();
  const activeQualityMobileLabel =
    qualityPreference === "auto"
      ? `AUTO · ${
          effectiveLodTier === "medium"
            ? "MED"
            : effectiveLodTier === "high"
              ? "HI"
              : effectiveLodTier === "low"
                ? "LO"
                : "2D"
        }`
      : qualityPreference === "medium"
        ? "MED"
        : qualityPreference.toUpperCase();
  const topRightHudPillClass =
    "inline-flex h-8 shrink-0 items-center justify-center rounded-full border border-white/12 bg-[#07070A]/75 font-mono-tech text-[11px] font-medium tracking-wider uppercase leading-none backdrop-blur-md transition-colors duration-200 hover:border-white/25 hover:bg-white/[0.06] cursor-pointer sm:h-9";

  const liveStageHeadline =
    liveRenderJob?.meta?.pipeline_stage === "stage_3_ffmpeg_compositor"
      ? "Rendering 9:16 H.264 + mastered audio"
      : liveRenderJob?.meta?.pipeline_stage === "stage_1_2_parallel_ai"
        ? "Running parallel audio ID & video analysis"
        : PROCESSING_STEPS[processingStage];

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-[#05060B] text-[#F7F7F2]">
      {/* STATIC MULTI-LOD 3D SOLAR SYSTEM NAVIGATION */}
      <SolarSystemNav
        universeId={activeUniverseId}
        universeName={
          activeUniverseId === DEFAULT_UNIVERSE_ID
            ? "ENCORECUT CORE"
            : activeUniverseEntry?.name ?? activeUniverseId.toUpperCase()
        }
        starColor={activeUniverseEntry?.starColor ?? "#FFF4D6"}
        planets={activeUniversePlanets}
        manifestUniverse={activeUniverseEntry}
        activePlanet={activePlanet}
        activeMoon={activeMoon}
        onSelectPlanet={handleSelectPlanet}
        onSelectMoon={handleSelectMoon}
        onStepBack={handleStepBack}
        audioElement={liveAudioEl}
        audioActive={liveAudioPlaying}
        externalAudioEnergyRef={labAudioEnergyRef}
        planetBadges={
          activeUniverseId === DEFAULT_UNIVERSE_ID ? planetBadges : undefined
        }
        moonBadges={
          activeUniverseId === DEFAULT_UNIVERSE_ID ? moonBadges : undefined
        }
        paused={isFeedOpen || mapOpen}
        isWarping={isWarping}
        engineRef={solarEngineRef}
        qualityPreference={qualityPreference}
        onEffectiveTierChange={handleEffectiveTierChange}
      />

      {/* BORDERLESS TOP-LEFT NAVIGATION & ALWAYS-VISIBLE ← BACK CONTROL */}
      {!isFeedOpen && (
      <header className="pointer-events-none fixed top-3.5 right-3 left-3 z-40 flex items-start justify-between gap-2 sm:top-5 sm:right-5 sm:left-5 sm:gap-4">
        <nav
          aria-label="Solar System Navigation"
          className="pointer-events-auto flex flex-col items-start gap-1.5"
        >
          {!activeDynamicPlanet ? (
            /* Clean borderless editorial wordmark + clickable current universe badge */
            <div className="flex min-h-8 items-center gap-2 sm:min-h-9 sm:gap-2.5">
              <span className="text-xs font-bold tracking-[0.22em] uppercase text-[#F7F7F2] sm:text-sm sm:tracking-[0.28em]">
                ENCORECUT
              </span>
              <button
                type="button"
                data-universe-badge="true"
                onClick={() => {
                  setMapInitialTab("multiverse");
                  setMapOpen(true);
                }}
                title="Switch universe in Multiverse Map"
                className="hidden items-center gap-1 rounded-full border border-[#00E5FF]/35 bg-[#00E5FF]/10 px-2 py-0.5 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase text-[#00E5FF] transition-colors hover:border-[#00E5FF] hover:bg-[#00E5FF]/20 cursor-pointer sm:inline-flex"
              >
                <Globe2 className="h-2.5 w-2.5" />
                <span>
                  {activeUniverseEntry?.name ?? activeUniverseId.toUpperCase()}
                </span>
              </button>
            </div>
          ) : (
            /* Tactile, unmistakable ← BACK button whenever zoomed into ANY Planet or Moon */
            <>
              <button
                type="button"
                onClick={handleStepBack}
                data-back-button="true"
                className="group inline-flex min-h-[44px] items-center gap-2 -ml-2 rounded-full bg-black/45 px-3.5 text-xs font-bold tracking-[0.18em] uppercase text-[#F7F7F2] backdrop-blur-md transition-colors hover:bg-black/65 hover:text-[#D9FF00] cursor-pointer"
                style={{ textShadow: "0 2px 14px rgba(0,0,0,0.9)" }}
              >
                <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-1" />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activeDynamicPlanet.spriteUrl}
                  alt=""
                  width={20}
                  height={20}
                  className="h-5 w-5 shrink-0 object-contain"
                />
                <span>
                  {activeDynamicMoon
                    ? `BACK TO ${activeDynamicPlanet.label}`
                    : "BACK TO SOLAR SYSTEM"}
                </span>
              </button>

              {/* Minimal borderless spatial path trail */}
              <div
                className="flex flex-wrap items-center gap-2 pl-2 font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#D1D5DB]"
                style={{
                  textShadow:
                    "0 1px 10px rgba(0,0,0,0.95), 0 0 18px rgba(0,0,0,0.85)",
                }}
              >
                <button
                  type="button"
                  onClick={() => handleSelectPlanet(null)}
                  data-back-to-system="true"
                  className="hover:text-[#D9FF00] cursor-pointer"
                >
                  {activeUniverseEntry?.name ?? "SYSTEM"}
                </button>
                <span className="text-white/25">/</span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveMoon(null);
                    syncUniverseUrl(activeUniverseId, activeDynamicPlanet.id, null);
                  }}
                  style={{ color: activeDynamicPlanet.accent }}
                  className="inline-flex items-center gap-1.5 hover:underline cursor-pointer"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={activeDynamicPlanet.spriteUrl}
                    alt=""
                    width={14}
                    height={14}
                    className="h-3.5 w-3.5 shrink-0 object-contain"
                  />
                  <span>{activeDynamicPlanet.label}</span>
                </button>
                {activeDynamicMoon && (
                  <>
                    <span className="text-white/25">/</span>
                    <span className="text-[#F7F7F2]">
                      {activeDynamicMoon.label}
                    </span>
                  </>
                )}
              </div>
            </>
          )}
        </nav>

        {/* Top-right MAP (M) trigger, Self-Collapsing Quality Selector & Stage QR */}
        {!hasRightDrawerOpen && (
          <div className="pointer-events-auto flex shrink-0 items-center gap-2">
            {/* Uniform MAP (M) trigger */}
            <button
              type="button"
              data-map-trigger="true"
              data-tour="hud-map"
              onClick={() => {
                setQualityOpen(false);
                setMapInitialTab("system");
                setMapOpen(true);
              }}
              title="Open 2D System & Multiverse Map (M)"
              className={`${topRightHudPillClass} gap-1.5 px-2.5 text-[#F7F7F2] sm:px-3`}
            >
              <Compass className="h-3.5 w-3.5 shrink-0 text-[#00E5FF]" />
              <span>MAP</span>
              <kbd className="hidden h-[18px] items-center justify-center rounded border border-white/15 bg-white/[0.06] px-1.5 font-mono-tech text-[9px] font-medium leading-none text-[#9CA3AF] sm:inline-flex">
                M
              </kbd>
            </button>

            {/* Grouped Quality + QR anchor for interactive spotlight guide (zero layout change) */}
            <div
              data-tour="hud-quality-qr"
              className="flex shrink-0 items-center gap-2"
            >
            {/* Self-Collapsing Graphics Quality Selector (AUTO | HIGH | MEDIUM | LOW | 2D) */}
            <div
              ref={qualityMenuRef}
              data-quality-toggle="true"
              data-tour="hud-quality"
              data-quality-expanded={qualityOpen ? "true" : "false"}
              className="relative flex shrink-0 items-center"
            >
              <div
                className={`inline-flex h-8 items-center overflow-hidden rounded-full border font-mono-tech text-[11px] font-medium tracking-wider uppercase leading-none backdrop-blur-md transition-[border-color,background-color] duration-200 sm:h-9 ${
                  qualityOpen
                    ? "border-white/25 bg-[#07070A]/88"
                    : "border-white/12 bg-[#07070A]/75 hover:border-white/25 hover:bg-white/[0.06]"
                }`}
              >
                {/* Collapsed compact active-quality trigger */}
                <button
                  type="button"
                  data-quality-trigger="true"
                  aria-haspopup="listbox"
                  aria-expanded={qualityOpen}
                  aria-label={`3D Render Quality: ${activeQualityDesktopLabel}`}
                  title={
                    qualityPreference === "auto"
                      ? `Auto quality (active: ${effectiveLodTier.toUpperCase()}${autoSteppedDown ? " · lag guard" : ""})`
                      : qualityPreference === "2d"
                        ? "Zero-WebGL 2D sprite mode"
                        : `Quality locked to ${qualityPreference.toUpperCase()}`
                  }
                  onClick={() => setQualityOpen((prev) => !prev)}
                  className={`inline-flex h-full shrink-0 items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-[max-width,opacity,padding] duration-200 ease-out ${
                    qualityOpen
                      ? "px-2.5 sm:pointer-events-none sm:max-w-0 sm:overflow-hidden sm:px-0 sm:opacity-0"
                      : "max-w-[200px] px-2.5 opacity-100 sm:px-3"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[#D9FF00]" />
                  <span className="text-[#D9FF00] sm:hidden">
                    {activeQualityMobileLabel}
                  </span>
                  <span className="hidden text-[#D9FF00] sm:inline">
                    {activeQualityDesktopLabel}
                  </span>
                  <ChevronDown
                    className={`h-3 w-3 shrink-0 text-[#9CA3AF] transition-transform duration-200 ${
                      qualityOpen ? "rotate-180 text-[#D9FF00]" : ""
                    }`}
                  />
                </button>

                {/* Desktop (>= 640px) inline horizontal expansion inside exact h-9 pill */}
                <div
                  role="listbox"
                  aria-label="3D Render Quality"
                  aria-hidden={!qualityOpen}
                  className={`hidden h-full items-center gap-0.5 overflow-hidden transition-[max-width,opacity,padding] duration-200 ease-out sm:inline-flex ${
                    qualityOpen
                      ? "max-w-[380px] px-[3px] opacity-100"
                      : "pointer-events-none max-w-0 px-0 opacity-0"
                  }`}
                >
                  {(["auto", "high", "medium", "low", "2d"] as const).map(
                    (tier) => {
                      const isSelected = qualityPreference === tier;
                      return (
                        <button
                          key={tier}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          tabIndex={qualityOpen ? 0 : -1}
                          data-quality-option={tier}
                          onClick={() => handleQualityChange(tier)}
                          className={`inline-flex h-[28px] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-2.5 font-mono-tech text-[11px] font-medium tracking-wider uppercase leading-none transition-colors duration-150 cursor-pointer ${
                            isSelected
                              ? "bg-[#D9FF00] font-semibold text-[#07070A]"
                              : "text-[#9CA3AF] hover:bg-white/[0.08] hover:text-[#F7F7F2]"
                          }`}
                        >
                          {tier.toUpperCase()}
                        </button>
                      );
                    }
                  )}
                </div>
              </div>

              {/* Mobile (< 640px) floating right-aligned pill tray directly beneath button */}
              {qualityOpen && (
                <div
                  role="listbox"
                  aria-label="3D Render Quality"
                  data-quality-mobile-tray="true"
                  className="absolute top-full right-0 z-50 mt-2 flex items-center gap-0.5 rounded-full border border-white/15 bg-[#07070A]/92 p-1 shadow-[0_16px_40px_rgba(0,0,0,0.85)] backdrop-blur-xl sm:hidden"
                >
                  {(["auto", "high", "medium", "low", "2d"] as const).map(
                    (tier) => {
                      const isSelected = qualityPreference === tier;
                      return (
                        <button
                          key={tier}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-quality-mobile-option={tier}
                          onClick={() => handleQualityChange(tier)}
                          className={`inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-2.5 font-mono-tech text-[11px] font-medium tracking-wider uppercase leading-none transition-colors duration-150 cursor-pointer ${
                            isSelected
                              ? "bg-[#D9FF00] font-semibold text-[#07070A]"
                              : "text-[#9CA3AF] hover:bg-white/[0.08] hover:text-[#F7F7F2]"
                          }`}
                        >
                          {tier.toUpperCase()}
                        </button>
                      );
                    }
                  )}
                </div>
              )}
            </div>

            {/* Uniform Stage QR trigger */}
            <button
              type="button"
              data-qr-trigger="true"
              data-tour="hud-qr"
              onClick={() => {
                setQualityOpen(false);
                setQrOpen(true);
              }}
              className={`${topRightHudPillClass} gap-1.5 px-2.5 text-[#F7F7F2] sm:px-3`}
              aria-label="Open Stage QR Code"
              title="Open Stage QR Code"
            >
              <QrCode className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]" />
              <span>QR</span>
            </button>
            </div>
          </div>
        )}
      </header>
      )}

      {/* UNIFIED COLLISION-PROOF BOTTOM HUD SHELL */}
      {!isFeedOpen && (
        <div
          ref={bottomHudRef}
          data-bottom-hud="true"
          data-bottom-hud-layout={forceStackedHud ? "stacked" : "responsive"}
          className={`pointer-events-none fixed inset-x-0 bottom-0 z-25 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 ${
            hasRightDrawerOpen ? "hidden md:block" : ""
          }`}
        >
          <div
            className={
              hasRightDrawerOpen
                ? "flex items-end justify-start"
                : forceStackedHud
                  ? "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_auto] items-center gap-x-2 gap-y-2"
                  : "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_auto] items-center gap-x-2 gap-y-2 xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] xl:items-end xl:gap-x-3"
            }
          >
            {/* LEFT SLOT: LIVE CONCERTS pill (portaled by LiveConcertsDock LEGO module) */}
            <div
              id="encorecut-hud-live-slot"
              ref={liveSlotRef}
              data-hud-slot="live"
              className={
                hasRightDrawerOpen
                  ? "hidden"
                  : forceStackedHud
                    ? "col-start-1 row-start-1 flex items-center justify-self-start"
                    : "col-start-1 row-start-1 flex items-center justify-self-start xl:col-start-1 xl:row-start-2"
              }
            />

            {/* CENTER HINT SLOT: Micro-hint / Non-core Return CTA / Planet Moon Hint */}
            <div
              data-hud-slot="hint"
              className={
                hasRightDrawerOpen
                  ? "hidden"
                  : forceStackedHud
                    ? "col-start-2 row-start-1 flex min-w-0 max-w-full flex-col items-center gap-1.5 justify-self-center text-center"
                    : "col-start-2 row-start-1 flex min-w-0 max-w-full flex-col items-center gap-1.5 justify-self-center text-center xl:col-start-2 xl:row-start-1"
              }
            >
              {!activePlanet && activeUniverseId !== DEFAULT_UNIVERSE_ID && (
                <div className="flex flex-col items-center gap-2 pb-0.5">
                  <div className="max-w-xl space-y-1">
                    <div
                      className="font-mono-tech text-[10px] font-bold tracking-[0.26em] uppercase text-[#D9FF00]"
                      style={{ textShadow: "0 2px 14px rgba(0,0,0,0.95)" }}
                    >
                      {`${activeUniverseEntry?.name ?? activeUniverseId.toUpperCase()} · ${activeUniverseEntry?.role.toUpperCase() ?? "SECTOR"}`}
                    </div>
                    <p
                      className="text-xs font-medium text-[#F7F7F2]/88 sm:text-sm"
                      style={{ textShadow: "0 2px 16px rgba(0,0,0,0.95)" }}
                    >
                      {activeUniverseEntry?.subtitle ??
                        "Explore procedural planetary worlds & jump across connected universes."}
                    </p>
                  </div>
                  <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        handleWarpToUniverse(DEFAULT_UNIVERSE_ID, null)
                      }
                      data-return-core="true"
                      className="liquid-cta inline-flex items-center gap-2 rounded-full px-5 py-2 text-[11px] font-bold tracking-[0.16em] uppercase cursor-pointer"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>Return to Encore Core</span>
                    </button>
                  </div>
                </div>
              )}

              {!activePlanet && (
                <span
                  data-hud-micro-hint="true"
                  className="hidden max-w-full truncate font-mono-tech text-[10px] font-medium tracking-[0.18em] uppercase text-[#9CA3AF]/80 md:inline [@media(max-height:519px)]:!hidden"
                  style={{ textShadow: "0 2px 12px rgba(0,0,0,0.9)" }}
                >
                  CLICK A PLANET · DRAG TO ORBIT · M FOR MAP
                </span>
              )}

              {activePlanetCfg && !activeMoon && (
                <div className="hidden flex-col items-center gap-0.5 md:flex [@media(max-height:519px)]:!hidden">
                  <div
                    className="font-mono-tech text-[10px] font-bold tracking-[0.24em] uppercase"
                    style={{
                      color: activePlanetCfg.accent,
                      textShadow: "0 2px 14px rgba(0,0,0,0.95)",
                    }}
                  >
                    {activePlanetCfg.code} · {activePlanetCfg.label}
                  </div>
                  <div
                    className="font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]/80"
                    style={{ textShadow: "0 2px 12px rgba(0,0,0,0.95)" }}
                  >
                    SELECT AN ORBITING MOON · CLICK SPACE OR PRESS ESC TO RETURN
                  </div>
                </div>
              )}
            </div>

            {/* RIGHT SLOT: '?' Onboarding Help button (portaled by OnboardingTour) */}
            <div
              id="encorecut-hud-help-slot"
              ref={helpSlotRef}
              data-hud-slot="help"
              className={
                hasRightDrawerOpen
                  ? "hidden"
                  : forceStackedHud
                    ? "col-start-3 row-start-1 flex items-center justify-self-end"
                    : "col-start-3 row-start-1 flex items-center justify-self-end xl:col-start-3 xl:row-start-2"
              }
            />

            {/* BOTTOM DOCK SLOT: 01–05 Planet Quick-Jump Dock */}
            <nav
              aria-label="Quick Pipeline Stepper"
              data-hud-dock="true"
              className={
                hasRightDrawerOpen
                  ? "flex max-w-full justify-start"
                  : forceStackedHud
                    ? "col-span-3 row-start-2 flex w-full min-w-0 justify-center"
                    : "col-span-3 row-start-2 flex w-full min-w-0 justify-center xl:col-span-1 xl:col-start-2 xl:row-start-2 xl:w-auto"
              }
            >
              <div
                ref={dockInnerRef}
                data-hud-dock-pill="true"
                data-tour="planet-dock"
                className="hud-scrollbar-none pointer-events-auto inline-flex h-8 max-w-full items-center gap-0.5 overflow-x-auto rounded-full border border-white/12 bg-[#07070A]/75 p-[3px] backdrop-blur-md sm:h-9 sm:gap-1"
              >
                {(activeUniverseId === DEFAULT_UNIVERSE_ID
                  ? [
                      ...SOLAR_PLANETS.map((p) => ({
                        id: p.id as string,
                        code: p.code,
                        label: p.label,
                        shortMobile:
                          p.id === "capture"
                            ? "Studio"
                            : p.id === "cinema"
                              ? "Cinema"
                              : p.id === "feed"
                                ? "Pulse"
                                : "War",
                        desktopLabel:
                          p.id === "capture"
                            ? "Capture & Sound"
                            : p.id === "cinema"
                              ? "Cinema"
                              : p.id === "feed"
                                ? "Pulse Feed"
                                : "War Room",
                        accent: p.accent,
                        spriteUrl: getPlanetSpriteUrl(
                          p.id,
                          DEFAULT_UNIVERSE_ID
                        ),
                        defaultMoon: p.moons[0]?.id as string | undefined,
                      })),
                      {
                        id: "audio-lab",
                        code: "05",
                        label: "AUDIO LAB",
                        shortMobile: "Audio",
                        desktopLabel: "Audio Lab",
                        accent: "#00E5FF",
                        spriteUrl: getPlanetSpriteUrl(
                          "audio-lab",
                          DEFAULT_UNIVERSE_ID
                        ),
                        defaultMoon: undefined,
                      },
                    ]
                  : activeUniversePlanets.map((p) => ({
                      id: p.id,
                      code: p.code,
                      label: p.label,
                      shortMobile: p.label.split(" ")[0],
                      desktopLabel: p.label,
                      accent: p.accent,
                      spriteUrl: p.spriteUrl,
                      defaultMoon: undefined,
                    }))
                ).map((planet) => {
                  const isCurrent = activePlanet === planet.id;
                  return (
                    <button
                      key={planet.id}
                      type="button"
                      onClick={() => {
                        if (planet.defaultMoon) {
                          handleSelectMoon(planet.id, planet.defaultMoon);
                        } else {
                          handleSelectPlanet(planet.id);
                        }
                      }}
                      aria-label={`${planet.code} ${planet.label}`}
                      title={`${planet.code} ${planet.label}`}
                      data-stepper-planet={planet.id}
                      style={
                        isCurrent
                          ? { backgroundColor: planet.accent, color: "#07070A" }
                          : undefined
                      }
                      className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 font-mono-tech text-[10px] font-medium tracking-wider uppercase leading-none transition-colors cursor-pointer sm:h-7 sm:gap-1.5 sm:px-3 sm:text-[11px] ${
                        isCurrent
                          ? "font-semibold"
                          : "text-[#9CA3AF] hover:bg-white/[0.08] hover:text-[#F7F7F2]"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={planet.spriteUrl}
                        alt=""
                        width={16}
                        height={16}
                        className="h-3.5 w-3.5 shrink-0 object-contain sm:h-4 sm:w-4"
                      />
                      <span
                        className="hidden sm:inline"
                        style={{ color: isCurrent ? "#07070A" : planet.accent }}
                      >
                        {planet.code}
                      </span>
                      <span className="sm:hidden">{planet.shortMobile}</span>
                      <span className="hidden sm:inline">
                        {planet.desktopLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </nav>
          </div>
        </div>
      )}

      {/* FULL-SCREEN 2D CROSS-PLATFORM VERTICAL PULSE FEED */}
      {isFeedOpen && (
        <div className="pulse-feed-enter fixed inset-0 z-30 bg-[#07070A]">
          <SocialFeedView
            key={`${feedInitialTab}-${feedFocusPostId ?? "default"}-${feedOpenComposer ? "post" : "view"}`}
            initialTab={feedInitialTab}
            initialFocusPostId={feedFocusPostId}
            openComposerOnMount={feedOpenComposer}
            jobs={jobs}
            onBackToSolarSystem={handleBackFromFeed}
            onGoToCapture={() => handleSelectMoon("capture", "sample-clips")}
            onFeedCountChange={setFeedPostCount}
          />
        </div>
      )}

      {/* SINGLE CLEAN EDGE-DOCKED WORKSPACE (BORDERLESS HAIRLINE PANEL — NEVER FLOATING POPUPS) */}
      {!isFeedOpen && activePlanetCfg && activeMoonCfg && (
        <aside
          data-moon-workspace={activeMoonCfg.id}
          className="pointer-events-auto fixed right-0 bottom-0 left-0 z-30 flex max-h-[62dvh] flex-col overflow-hidden border-t border-white/12 bg-[#06070C]/88 backdrop-blur-2xl md:top-0 md:right-0 md:bottom-0 md:left-auto md:max-h-none md:w-[min(500px,45vw)] md:border-t-0 md:border-l"
        >
          {/* Edge-Docked Workspace Header with Pre-Baked 2D Planet Sprite & Hairline Moon Tabs */}
          <div className="border-b border-white/10 px-6 pt-5 pb-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={getPlanetSpriteUrl(activePlanetCfg.id)}
                  alt={activePlanetCfg.label}
                  width={32}
                  height={32}
                  className="h-8 w-8 shrink-0 object-contain"
                />
                <div>
                  <div className="font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase">
                    <span style={{ color: activePlanetCfg.accent }}>
                      {activePlanetCfg.code} {activePlanetCfg.label}
                    </span>
                  </div>
                  <h2 className="mt-0.5 text-xl font-bold leading-tight tracking-tight uppercase text-[#F7F7F2]">
                    {activeMoonCfg.label}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQrOpen(true)}
                className="inline-flex items-center gap-1 font-mono-tech text-[10px] uppercase text-[#9CA3AF] hover:text-[#D9FF00] cursor-pointer"
                aria-label="Stage QR Code"
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>QR</span>
              </button>
            </div>

            {/* Clean Borderless Underlined Sibling Moon Switcher */}
            <div className="mt-3 flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
              {activePlanetCfg.moons.map((m) => {
                const isActive = m.id === activeMoonCfg.id;
                const tabLabel = COMPACT_MOON_TAB_LABELS[m.id] ?? m.label;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setActiveMoon(m.id)}
                    style={{
                      color: isActive ? m.accent : "#9CA3AF",
                      borderBottomColor: isActive ? m.accent : "transparent",
                    }}
                    className={`whitespace-nowrap border-b-2 pb-1 font-mono-tech text-[10px] font-bold uppercase transition-colors hover:text-white cursor-pointer ${
                      activePlanetCfg.moons.length >= 4
                        ? "tracking-[0.09em]"
                        : "tracking-[0.14em]"
                    }`}
                  >
                    {tabLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Scrollable Workspace Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {/* ============================================================
                PLANET 01: CAPTURE & UPLOAD — UNIFIED EFFORTLESS FLOW
               ============================================================ */}
            {isCaptureWorkspace && (
              <div className="space-y-5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*"
                  multiple
                  onChange={(e) => {
                    handleFilesSelected(e.target.files);
                    e.currentTarget.value = "";
                  }}
                  className="hidden"
                />
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="video/*"
                  capture="environment"
                  onChange={(e) => handleFilesSelected(e.target.files)}
                  className="hidden"
                />

                {/* Immediate Live Thumbnail & Duration Preview */}
                <div className="flex items-center gap-4 border-b border-white/10 pb-5">
                  <div className="relative aspect-[9/16] w-[82px] shrink-0 overflow-hidden bg-black">
                    <video
                      key={activePreviewVideoSrc}
                      src={activePreviewVideoSrc}
                      muted
                      loop
                      playsInline
                      preload="metadata"
                      onMouseEnter={(e) => {
                        e.currentTarget.play().catch(() => {});
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.pause();
                      }}
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) {
                          setPreviewDurationSec(Math.round(d * 10) / 10);
                        }
                      }}
                      className="h-full w-full bg-black object-contain"
                    />
                    {previewDurationSec !== null && (
                      <span className="absolute right-1 bottom-1 bg-black/80 px-1.5 py-0.5 font-mono-tech text-[9px] font-bold text-[#D9FF00]">
                        {previewDurationSec.toFixed(0)}s
                      </span>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase text-[#D9FF00]">
                      {uploadedFiles.length > 0
                        ? "CUSTOM VIDEO READY"
                        : "STAGE CAPTURE READY"}
                    </div>
                    <div className="truncate text-base font-bold text-[#F7F7F2]">
                      {uploadedFiles.length > 0
                        ? uploadedFiles[0].name
                        : `${activeSlot?.artist ?? "Coldplay"} — ${activeSlot?.track_title ?? "Viva La Vida"}`}
                    </div>
                    <div className="font-mono-tech text-[11px] text-[#9CA3AF]">
                      {uploadedFiles.length > 0
                        ? `${(uploadedFiles[0].size / (1024 * 1024)).toFixed(2)} MB${uploadedFiles.length > 1 ? ` · +${uploadedFiles.length - 1} more clip${uploadedFiles.length > 2 ? "s" : ""}` : ""}`
                        : `${activeSlot?.venue ?? activeStage?.name ?? "Main Stage"} · ${activeSlot?.bpm ?? 118} BPM`}
                    </div>
                    {uploadedFiles.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setUploadedFiles([]);
                          if (fileInputRef.current) {
                            fileInputRef.current.value = "";
                          }
                          setRenderError(null);
                        }}
                        className="font-mono-tech text-[10px] font-bold uppercase text-[#FF4D1C] hover:underline cursor-pointer"
                      >
                        Remove File
                      </button>
                    )}
                  </div>
                </div>

                {/* Drag-and-Drop / Tap-to-Upload + Mobile Camera Film Live */}
                <div
                  data-tour="capture-studio"
                  className="grid grid-cols-1 gap-2 sm:grid-cols-12"
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragOver(true);
                  }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragOver(false);
                    handleFilesSelected(e.dataTransfer.files);
                  }}
                >
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className={`flex w-full items-center gap-3 border border-dashed px-4 py-3.5 text-left transition-colors cursor-pointer sm:col-span-8 ${
                      isDragOver || activeMoon === "upload-video"
                        ? "border-[#D9FF00] bg-[#D9FF00]/[0.06]"
                        : "border-white/20 bg-white/[0.02] hover:border-[#D9FF00]/70"
                    }`}
                  >
                    <Upload className="h-5 w-5 shrink-0 text-[#D9FF00]" />
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[#F7F7F2]">
                        Upload Concert Video
                      </div>
                      <div className="text-[11px] text-[#9CA3AF]">
                        MP4, MOV, WebM · Up to 3 clips
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="flex w-full items-center justify-center gap-2 border border-[#00E5FF]/40 bg-[#00E5FF]/[0.07] px-3 py-3.5 text-center transition-colors hover:border-[#00E5FF] hover:bg-[#00E5FF]/15 cursor-pointer sm:col-span-4 sm:flex-col sm:gap-1"
                  >
                    <Camera className="h-4 w-4 shrink-0 text-[#00E5FF]" />
                    <span className="font-mono-tech text-[10px] font-bold tracking-[0.12em] uppercase text-[#F7F7F2]">
                      Film Live
                    </span>
                  </button>
                </div>

                {/* 1-Tap Showcase Concert Clips Alongside Upload */}
                <div className="space-y-2 border-b border-white/10 pb-5">
                  <div className="flex items-center justify-between font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]">
                    <span>Or 1-Tap Live Concert Showcase ({timetable.slots.length})</span>
                    <span className="text-[#D9FF00]/80">~28s Raw → Studio</span>
                  </div>

                  <div className="max-h-[250px] divide-y divide-white/8 overflow-y-auto border-y border-white/8 pr-1">
                    {timetable.slots.map((slot, idx) => {
                      const stage = timetable.stages.find(
                        (s) => s.stage_qr === slot.stage_qr
                      );
                      const selected =
                        selectedSlotId === slot.id &&
                        uploadedFiles.length === 0;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          onClick={() => handleSelectSlot(slot.id, slot.stage_qr)}
                          className={`flex w-full items-center justify-between gap-2 px-2 py-2 text-left transition-colors cursor-pointer ${
                            selected
                              ? "bg-[#D9FF00]/10"
                              : "hover:bg-white/[0.03]"
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="font-mono-tech w-5 shrink-0 text-[10px] font-bold text-[#D9FF00]">
                              {String(idx + 1).padStart(2, "0")}
                            </span>
                            {sanitizeMediaUrl(slot.album_cover_medium) ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={sanitizeMediaUrl(slot.album_cover_medium)!}
                                alt={`${slot.artist} — ${slot.track_title}`}
                                className="h-8 w-8 shrink-0 rounded object-cover"
                              />
                            ) : (
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-white/10 text-[#00E5FF]">
                                <Music className="h-3.5 w-3.5" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-[#F7F7F2] sm:text-sm">
                                {slot.artist} — {slot.track_title}
                              </div>
                              <div className="truncate font-mono-tech text-[10px] text-[#9CA3AF]">
                                {slot.venue ?? stage?.name ?? slot.stage_qr}
                              </div>
                            </div>
                          </div>
                          {selected && (
                            <Check className="h-4 w-4 shrink-0 text-[#D9FF00]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* ============================================================
                    AUDIO STUDIO — TRACK OVERRIDE & FULL STEM
                   ============================================================ */}
                <div className="space-y-3 border-b border-white/10 pb-5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#00E5FF]">
                      SOUNDTRACK OVERRIDE
                    </span>
                    {!selectedCatalogTrack && (
                      <span className="truncate font-mono-tech text-[9px] uppercase text-[#9CA3AF]">
                        {uploadedFiles.length > 0
                          ? "Auto-detect on render"
                          : `Synced · ${detectedArtist}`}
                      </span>
                    )}
                  </div>

                  {/* Show override banner only when a custom catalog track is actively chosen */}
                  {selectedCatalogTrack && (
                    <div className="flex items-center gap-3.5 border-l-2 border-[#D9FF00] bg-[#D9FF00]/[0.08] px-3.5 py-2.5">
                      {sanitizeMediaUrl(selectedCatalogTrack.album_cover_medium) ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={sanitizeMediaUrl(selectedCatalogTrack.album_cover_medium)!}
                          alt={`${selectedCatalogTrack.artist} — ${selectedCatalogTrack.track_title}`}
                          className="h-10 w-10 shrink-0 object-cover"
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center bg-white/10 text-[#D9FF00]">
                          <Music className="h-4 w-4" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="font-mono-tech text-[9px] font-bold tracking-[0.16em] uppercase text-[#D9FF00]">
                          {selectedCatalogTrack.source === "deezer_live"
                            ? "STUDIO TRACK · 30S PREVIEW READY"
                            : "STUDIO TRACK OVERRIDE"}
                        </div>
                        <div className="truncate text-sm font-bold text-[#F7F7F2]">
                          {selectedCatalogTrack.artist} —{" "}
                          {selectedCatalogTrack.track_title}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setSelectedCatalogTrack(null)}
                        className="shrink-0 whitespace-nowrap rounded-full border border-white/15 bg-black/40 px-2.5 py-1 font-mono-tech text-[10px] font-bold uppercase text-[#D1D5DB] transition-colors hover:border-[#D9FF00]/60 hover:text-white cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                  )}

                  <TrackSearchPicker
                    selectedTrack={selectedCatalogTrack}
                    onSelect={(track) => {
                      setSelectedCatalogTrack(track);
                      if (track) setAudioMode("replace");
                    }}
                    placeholder="Search any song or artist..."
                    hideSelectedBanner
                  />

                  {/* Optional Full-Length Studio Master Upload (.mp3 / .wav) for syncing beyond 30s Deezer previews */}
                  <div className="border border-white/12 bg-white/[0.025] px-3.5 py-2.5">
                    <input
                      ref={studioAudioInputRef}
                      type="file"
                      accept="audio/*,.mp3,.wav,.m4a,.flac"
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        setStudioAudioFile(f);
                        if (f) setAudioMode("replace");
                      }}
                      className="hidden"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase text-[#00E5FF]">
                          {studioAudioFile
                            ? "FULL STUDIO STEM ATTACHED"
                            : "OPTIONAL · FULL STUDIO TRACK (.MP3 / .WAV)"}
                        </div>
                        <div className="truncate text-[11px] text-[#9CA3AF]">
                          {studioAudioFile
                            ? `${studioAudioFile.name} (${(studioAudioFile.size / (1024 * 1024)).toFixed(2)} MB)`
                            : "Deezer streams 30s previews. Attach a full studio file to phase-lock any verse or finale."}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {studioAudioFile && (
                          <button
                            type="button"
                            onClick={() => {
                              setStudioAudioFile(null);
                              if (studioAudioInputRef.current) {
                                studioAudioInputRef.current.value = "";
                              }
                            }}
                            className="font-mono-tech text-[10px] font-bold uppercase text-[#FF4D1C] hover:underline cursor-pointer"
                          >
                            Remove
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => studioAudioInputRef.current?.click()}
                          className="glass-pill shrink-0 rounded-full px-3 py-1 font-mono-tech text-[10px] font-bold uppercase text-[#D9FF00] hover:border-[#D9FF00]/60 cursor-pointer"
                        >
                          {studioAudioFile ? "Swap" : "Upload Audio"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Audio Processing Mode + Live A/B Studio Visualizer */}
                <div className="space-y-3 border-b border-white/10 pb-5">
                  <div className="font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#D9FF00]">
                    AUDIO PROCESSING MODE
                  </div>

                  <div className="grid grid-cols-1 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setAudioMode("eq_master")}
                      className={`border-l-2 px-4 py-3.5 text-left transition-all cursor-pointer ${
                        audioMode === "eq_master"
                          ? "border-[#00E5FF] bg-[#00E5FF]/10"
                          : "border-white/15 bg-white/[0.025] hover:bg-white/[0.05]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-xs font-bold tracking-[0.12em] uppercase text-[#F7F7F2]">
                          <Waves className="h-4 w-4 text-[#00E5FF]" />
                          RESCUE &amp; MASTER ORIGINAL
                        </span>
                        {audioMode === "eq_master" && (
                          <span className="font-mono-tech text-[9px] font-bold uppercase text-[#00E5FF]">
                            ACTIVE
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
                        Keeps your real live performance audio, removes crowd
                        rumble &amp; mic harshness, and masters loudness cleanly.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setAudioMode("replace")}
                      className={`border-l-2 px-4 py-3.5 text-left transition-all cursor-pointer ${
                        audioMode === "replace"
                          ? "border-[#D9FF00] bg-[#D9FF00]/10"
                          : "border-white/15 bg-white/[0.025] hover:bg-white/[0.05]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-xs font-bold tracking-[0.12em] uppercase text-[#F7F7F2]">
                          <Sparkles className="h-4 w-4 text-[#D9FF00]" />
                          REPLACE WITH STUDIO TRACK
                        </span>
                        {audioMode === "replace" && (
                          <span className="font-mono-tech text-[9px] font-bold uppercase text-[#D9FF00]">
                            ACTIVE
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
                        Swaps in the clean studio master locked to the beat,
                        with optional live crowd energy blended underneath.
                      </p>
                    </button>
                  </div>

                  {audioMode === "replace" && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#9CA3AF]">Crowd Ambience</span>
                        <span className="font-mono-tech font-bold text-[#D9FF00]">
                          {crowdBedPct === 0
                            ? "0% (Pure Studio)"
                            : `${crowdBedPct}%`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={25}
                        step={1}
                        value={crowdBedPct}
                        onChange={(e) => setCrowdBedPct(Number(e.target.value))}
                        className="w-full accent-[#D9FF00]"
                        aria-label="Crowd Ambience percentage"
                      />
                    </div>
                  )}

                  {/* VISUAL EQ / FREQUENCY CURVE + INSTANT A/B LISTEN */}
                  <AudioStudioVisualizer
                    mode={audioMode}
                    crowdBedPct={crowdBedPct}
                    rawMediaUrl={activePreviewVideoSrc}
                    studioPreviewUrl={activeStudioPreviewSrc}
                    artistLabel={
                      selectedCatalogTrack
                        ? selectedCatalogTrack.artist
                        : uploadedFiles.length > 0
                          ? "Custom Clip"
                          : detectedArtist
                    }
                    trackLabel={
                      selectedCatalogTrack
                        ? selectedCatalogTrack.track_title
                        : uploadedFiles.length > 0
                          ? uploadedFiles[0].name
                          : detectedTrack
                    }
                    isCustomAutoDetect={
                      uploadedFiles.length > 0 && !selectedCatalogTrack
                    }
                    studioFallbackLabel={`${activeSlot?.artist ?? "The Motans"} — ${activeSlot?.track_title ?? "Weekend"}`}
                    energyRef={labAudioEnergyRef}
                  />
                </div>

                {/* Single Optional Contact Field + Clean Consent */}
                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="encorecut-contact-input"
                      className="block font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]"
                    >
                      Send Reel To (Optional Phone or Email)
                    </label>
                    <input
                      id="encorecut-contact-input"
                      type="text"
                      value={contact}
                      onChange={(e) => setContact(e.target.value)}
                      placeholder="+40722123456 or you@example.com"
                      className="mt-1.5 w-full border-b border-white/20 bg-transparent py-2 font-mono-tech text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:border-[#D9FF00] focus:outline-none sm:text-xs"
                    />
                  </div>

                  <label className="flex items-start gap-2.5 text-xs text-[#9CA3AF] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ugcConsent}
                      onChange={(e) => {
                        setUgcConsent(e.target.checked);
                        if (e.target.checked) setRenderError(null);
                      }}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#D9FF00]"
                    />
                    <span>
                      Clear clip for artist highlights &amp; unlock studio 9:16
                      reel.
                    </span>
                  </label>
                </div>
              </div>
            )}

            {/* ============================================================
                PLANET 02: REEL CINEMA — WATCH & A/B AUDITION
               ============================================================ */}
            {activeMoon === "watch-ab" && (
              <div className="space-y-3">
                {!isRendering && renderError && (
                  <div className="space-y-2.5 border-l-2 border-[#FF4D1C] bg-[#FF4D1C]/12 p-3 text-xs text-[#FFB39E]">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF4D1C]" />
                      <div className="min-w-0">
                        <div className="font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase text-[#FF4D1C]">
                          Render Error
                        </div>
                        <p className="mt-0.5 text-xs text-[#F7F7F2]">
                          {renderError}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      <button
                        type="button"
                        onClick={() => void handleRenderClip()}
                        className="liquid-cta rounded-full px-3 py-1 font-mono-tech text-[10px] font-bold uppercase cursor-pointer"
                      >
                        Retry Render
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenderError(null);
                          handleSelectMoon(
                            "capture",
                            uploadedFiles.length > 0
                              ? "upload-video"
                              : "sample-clips"
                          );
                        }}
                        className="rounded-full border border-white/15 px-3 py-1 font-mono-tech text-[10px] font-bold uppercase text-[#D1D5DB] hover:text-white cursor-pointer"
                      >
                        ← Back to Capture
                      </button>
                    </div>
                  </div>
                )}

                {isRendering ? (
                  <div className="space-y-4 py-2">
                    <div className="text-center">
                      <div className="font-mono-tech text-[10px] font-bold tracking-[0.24em] uppercase text-[#D9FF00]">
                        9:16 STUDIO MASTER PIPELINE
                      </div>
                      <h3 className="mt-1 text-base font-bold text-[#F7F7F2]">
                        {liveStageHeadline}
                      </h3>
                    </div>
                    <PhaseLockVisualizer
                      elapsedSec={renderElapsedSec}
                      syncOffsetSec={activeSlot?.default_sync_offset_sec ?? 4.2}
                      artistHint={
                        uploadedFiles.length > 0 && !selectedCatalogTrack
                          ? "Custom Concert Clip"
                          : detectedArtist
                      }
                      trackHint={
                        uploadedFiles.length > 0 && !selectedCatalogTrack
                          ? uploadedFiles[0].name
                          : detectedTrack
                      }
                      stageTag={activeStage?.name ?? "Main Stage"}
                      liveJob={liveRenderJob}
                    />
                    <div className="flex justify-center">
                      <button
                        type="button"
                        onClick={resolveFallbackReel}
                        className="font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF] hover:text-[#D9FF00] cursor-pointer"
                      >
                        Preview Latest Ready Reel (Ctrl+Shift+F)
                      </button>
                    </div>
                  </div>
                ) : activeCinemaJob ? (
                  <>
                    {playableJobs.length > 1 && (
                      <div className="flex items-center gap-2.5 overflow-x-auto border-b border-white/10 pb-2.5">
                        {playableJobs.slice(0, 12).map((j) => {
                          const active = j.job_id === activeCinemaJob.job_id;
                          const modeTag =
                            j.meta?.audio_mode === "eq_master"
                              ? "EQ"
                              : "STUDIO";
                          return (
                            <button
                              key={j.job_id}
                              type="button"
                              onClick={() => setActiveCinemaJobId(j.job_id)}
                              className={`inline-flex shrink-0 items-center gap-1.5 border-b pb-1 font-mono-tech text-[10px] font-bold transition-colors cursor-pointer ${
                                active
                                  ? "border-[#FF2A85] text-[#FF2A85]"
                                  : "border-transparent text-[#9CA3AF] hover:text-white"
                              }`}
                            >
                              <span>
                                {j.audio_match.artist} ·{" "}
                                {j.audio_match.track_title}
                              </span>
                              <span
                                className={`rounded px-1 py-0.5 text-[8px] font-bold tracking-wider uppercase ${
                                  modeTag === "EQ"
                                    ? "bg-[#00E5FF]/15 text-[#00E5FF]"
                                    : "bg-[#D9FF00]/15 text-[#D9FF00]"
                                }`}
                              >
                                {modeTag}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <ReelResultPlayer
                      key={activeCinemaJob.job_id}
                      job={activeCinemaJob}
                      focusMode="watch-ab"
                      onReset={() =>
                        handleSelectMoon("capture", "sample-clips")
                      }
                      onOpenShare={() =>
                        handleSelectMoon("cinema", "safezone-share")
                      }
                      onAudioSourceChange={handleAudioSourceChange}
                    />

                    {/* 1-Click Publish to Pulse Feed Bar */}
                    <div className="space-y-2.5 border-t border-white/10 pt-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-mono-tech text-[10px] font-bold tracking-[0.18em] uppercase text-[#00E5FF]">
                          <Radio className="h-3.5 w-3.5" />
                          <span>Pulse Feed Drop</span>
                        </span>
                        {(quickPublishedByJob[activeCinemaJob.job_id] ||
                          activeCinemaJob.meta?.social_post_id) && (
                          <span className="font-mono-tech text-[9px] font-bold uppercase text-[#D9FF00]">
                            Published
                          </span>
                        )}
                      </div>

                      {quickPublishedByJob[activeCinemaJob.job_id] ||
                      activeCinemaJob.meta?.social_post_id ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleOpenPostInFeed(
                              quickPublishedByJob[activeCinemaJob.job_id] ||
                                activeCinemaJob.meta!.social_post_id!
                            )
                          }
                          className="flex w-full items-center justify-between gap-2 rounded-full border border-[#00E5FF]/55 bg-[#00E5FF]/12 px-4 py-2.5 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#00E5FF] transition-colors hover:bg-[#00E5FF]/22 cursor-pointer"
                        >
                          <span>View Your Post in Pulse Feed</span>
                          <ArrowRight className="h-4 w-4 shrink-0" />
                        </button>
                      ) : (
                        <div className="space-y-2">
                          <input
                            type="text"
                            maxLength={280}
                            value={quickPublishCaption}
                            onChange={(e) => {
                              setQuickPublishCaption(e.target.value);
                              if (quickPublishError) setQuickPublishError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !quickPublishing) {
                                e.preventDefault();
                                void handleQuickPublishToFeed(activeCinemaJob);
                              }
                            }}
                            placeholder="Add a caption for Pulse Feed (optional)..."
                            aria-label="Pulse Feed caption"
                            className="w-full border-b border-white/18 bg-transparent py-1.5 text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:border-[#00E5FF] focus:outline-none sm:text-xs"
                          />
                          {quickPublishError && (
                            <p className="text-[11px] text-[#FF4D1C]">
                              {quickPublishError}
                            </p>
                          )}
                          <button
                            type="button"
                            disabled={quickPublishing}
                            onClick={() =>
                              void handleQuickPublishToFeed(activeCinemaJob)
                            }
                            className="flex w-full items-center justify-center gap-2 rounded-full border border-[#D9FF00]/55 bg-[#D9FF00]/12 px-4 py-2.5 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#D9FF00] transition-colors hover:bg-[#D9FF00] hover:text-[#07070A] disabled:opacity-50 cursor-pointer"
                          >
                            {quickPublishing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            <span>Publish to Pulse Feed</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="space-y-3 py-8 text-center">
                    <Film className="mx-auto h-8 w-8 text-[#FF2A85]" />
                    <p className="text-sm text-[#9CA3AF]">
                      No rendered reel ready yet.
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        handleSelectMoon("capture", "sample-clips")
                      }
                      className="liquid-cta px-5 py-2.5 text-xs font-bold uppercase cursor-pointer"
                    >
                      Go To Capture &amp; Upload
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* ============================================================
                PLANET 02: REEL CINEMA — SAFE-ZONE & SHARE
               ============================================================ */}
            {activeMoon === "safezone-share" && (
              <div className="space-y-3">
                {activeCinemaJob ? (
                  <>
                    <ReelResultPlayer
                      key={`share-${activeCinemaJob.job_id}`}
                      job={activeCinemaJob}
                      focusMode="safezone-share"
                      onReset={() => handleSelectMoon("capture", "sample-clips")}
                      onAudioSourceChange={handleAudioSourceChange}
                    />
                    <div className="border-t border-white/10 pt-3">
                      {quickPublishedByJob[activeCinemaJob.job_id] ||
                      activeCinemaJob.meta?.social_post_id ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleOpenPostInFeed(
                              quickPublishedByJob[activeCinemaJob.job_id] ||
                                activeCinemaJob.meta!.social_post_id!
                            )
                          }
                          className="flex w-full items-center justify-between gap-2 rounded-full border border-[#00E5FF]/55 bg-[#00E5FF]/12 px-4 py-2.5 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#00E5FF] transition-colors hover:bg-[#00E5FF]/22 cursor-pointer"
                        >
                          <span>View in Pulse Feed</span>
                          <ArrowRight className="h-4 w-4 shrink-0" />
                        </button>
                      ) : (
                        <div className="space-y-2">
                          {quickPublishError && (
                            <p className="text-[11px] text-[#FF4D1C]">
                              {quickPublishError}
                            </p>
                          )}
                          <button
                            type="button"
                            disabled={quickPublishing}
                            onClick={() =>
                              void handleQuickPublishToFeed(activeCinemaJob)
                            }
                            className="flex w-full items-center justify-center gap-2 rounded-full border border-[#D9FF00]/55 bg-[#D9FF00]/12 px-4 py-2.5 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#D9FF00] transition-colors hover:bg-[#D9FF00] hover:text-[#07070A] disabled:opacity-50 cursor-pointer"
                          >
                            {quickPublishing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            <span>Publish to Pulse Feed</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="py-8 text-center text-sm text-[#9CA3AF]">
                    Render a reel first from Capture &amp; Upload to inspect
                    safe zones and share.
                  </div>
                )}
              </div>
            )}

            {/* ============================================================
                PLANET 03: WAR ROOM — LIVE CLIPS & SUPERCUT
               ============================================================ */}
            {activeMoon === "live-clips" && (
              <div className="space-y-4">
                <div
                  data-tour="war-room"
                  className="flex flex-wrap items-center gap-2 border-b border-white/10 pb-3"
                >
                  <select
                    value={artistFilter}
                    onChange={(e) => setArtistFilter(e.target.value)}
                    aria-label="Filter clips by artist"
                    className="border-b border-white/20 bg-transparent px-2 py-1 text-[16px] text-[#F7F7F2] focus:border-[#FF4D1C] focus:outline-none sm:text-xs"
                  >
                    {warRoomArtists.map((a) => (
                      <option key={a} value={a} className="bg-[#0B0D14]">
                        {a === "ALL" ? "All Artists" : a}
                      </option>
                    ))}
                  </select>

                  <select
                    value={sponsorFilter}
                    onChange={(e) => setSponsorFilter(e.target.value)}
                    aria-label="Filter clips by sponsor"
                    className="border-b border-white/20 bg-transparent px-2 py-1 text-[16px] text-[#F7F7F2] focus:border-[#FF4D1C] focus:outline-none sm:text-xs"
                  >
                    {warRoomSponsors.map((sp) => (
                      <option key={sp} value={sp} className="bg-[#0B0D14]">
                        {sp === "ALL" ? "All Sponsors" : sp}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    disabled={!canStitch || stitching}
                    onClick={handleStitchSupercut}
                    className={`ml-auto inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[11px] font-bold uppercase transition-all ${
                      canStitch
                        ? "liquid-cta cursor-pointer"
                        : "cursor-not-allowed border border-white/10 text-[#636878]"
                    }`}
                  >
                    {stitching ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Layers className="h-3.5 w-3.5" />
                    )}
                    <span>Supercut ({selectedJobs.length})</span>
                  </button>
                </div>

                {selectedTrackKey === "MISMATCH" && (
                  <p className="text-xs text-[#FF4D1C]">
                    Select 2–5 clips from the same song to stitch a Multi-Angle
                    Supercut.
                  </p>
                )}
                {stitchError && (
                  <p className="text-xs text-[#FF4D1C]">{stitchError}</p>
                )}

                {supercuts.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {supercuts.slice(0, 3).map((sc) => {
                      const shortId = sc.supercut_id
                        .replace(/^supercut_/, "")
                        .slice(0, 6);
                      return (
                        <button
                          key={sc.supercut_id}
                          type="button"
                          onClick={() => setActiveSupercut(sc)}
                          className="inline-flex items-center gap-1.5 border border-[#D9FF00]/40 px-2.5 py-1 text-[11px] font-semibold text-[#D9FF00] cursor-pointer"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>
                            {sc.artist} ({sc.source_job_ids.length} angles)
                          </span>
                          <span className="font-mono-tech text-[9px] text-[#9CA3AF]">
                            #{shortId}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {filteredWarRoomJobs.map((job, idx) => {
                    const isChecked = selectedIds.includes(job.job_id);
                    const canMixClip =
                      job.status !== "processing" &&
                      job.status !== "failed" &&
                      Boolean(job.outputs.rendered_reel_url);
                    const needsReview =
                      job.status !== "processing" &&
                      job.status !== "failed" &&
                      (job.status === "needs_review" ||
                        job.outputs.artist_approval === "pending_review");
                    return (
                      <article
                        key={job.job_id}
                        className={`overflow-hidden border transition-all ${
                          isChecked
                            ? "border-[#D9FF00] bg-[#D9FF00]/[0.06]"
                            : "border-white/10 bg-white/[0.02]"
                        }`}
                      >
                        <div className="relative aspect-[9/16] w-full bg-black">
                          {sanitizeMediaUrl(job.outputs.rendered_reel_url) ? (
                            <video
                              src={sanitizeMediaUrl(job.outputs.rendered_reel_url)!}
                              muted
                              loop
                              playsInline
                              preload={idx < 8 ? "metadata" : "none"}
                              onMouseEnter={(e) => {
                                e.currentTarget.play().catch(() => {});
                              }}
                              onMouseLeave={(e) => {
                                e.currentTarget.pause();
                              }}
                              className="h-full w-full bg-black object-contain"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center font-mono-tech text-[10px] text-[#9CA3AF]">
                              {job.status === "failed"
                                ? "FAILED"
                                : "PROCESSING"}
                            </div>
                          )}

                          <label
                            className={`absolute top-2 left-2 flex items-center gap-1 bg-black/75 px-2 py-0.5 text-[10px] font-semibold ${
                              canMixClip
                                ? "text-white cursor-pointer"
                                : "text-[#636878] cursor-not-allowed opacity-60"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={!canMixClip}
                              onChange={() => toggleSelectClip(job.job_id)}
                              className="h-3 w-3 accent-[#D9FF00] disabled:cursor-not-allowed"
                            />
                            <span>Mix</span>
                          </label>

                          <span
                            title="AI Viral Score (0–100): predicts drop energy & organic reel shareability"
                            className="absolute top-2 right-2 bg-black/80 px-2 py-0.5 font-mono-tech text-[10px] font-bold text-[#D9FF00]"
                          >
                            VIRAL {job.video_analysis.viral_score}
                          </span>

                          {needsReview && (
                            <span className="absolute bottom-2 left-2 bg-[#FF4D1C] px-2 py-0.5 font-mono-tech text-[9px] font-bold uppercase text-[#07070A]">
                              Review
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-[#F7F7F2]">
                              {job.audio_match.artist}
                            </div>
                            <div className="truncate text-[11px] text-[#9CA3AF]">
                              {job.audio_match.track_title}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setInspectedJob(job)}
                            className="inline-flex shrink-0 items-center gap-1 font-mono-tech text-[10px] font-bold uppercase text-[#FF4D1C] hover:underline cursor-pointer"
                          >
                            <Eye className="h-3 w-3" />
                            <span>Inspect</span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ============================================================
                PLANET 03: WAR ROOM — APPROVALS, SPONSORS & FAN CRM
               ============================================================ */}
            {activeMoon === "approvals" && (
              <RightsQueueTab
                jobs={jobs}
                artists={artists}
                compact
                onToggleArtistReview={handleToggleArtistReview}
                onModerationAction={handleModerationAction}
                onInspect={(job) => setInspectedJob(job)}
              />
            )}

            {activeMoon === "sponsors-roi" && (
              <SponsorRoiTab
                jobs={jobs}
                compact
                onSelectSponsor={(brand) => {
                  setSponsorFilter(brand);
                  setArtistFilter("ALL");
                  handleSelectMoon("war-room", "live-clips");
                }}
              />
            )}

            {activeMoon === "fan-crm" && <FanCrmTab jobs={jobs} compact />}
          </div>

          {/* Sticky Bottom Footer for Capture & Upload so RENDER REEL is always visible without scrolling */}
          {isCaptureWorkspace && (
            <div className="shrink-0 border-t border-white/10 bg-[#06070C]/95 px-6 py-3 backdrop-blur-md">
              {renderError && (
                <div className="mb-2.5 flex items-center gap-2 border-l-2 border-[#FF4D1C] bg-[#FF4D1C]/10 px-3 py-2 text-xs text-[#FFB39E]">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#FF4D1C]" />
                  <span>{renderError}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleRenderClip()}
                disabled={isRendering}
                className="liquid-cta flex w-full items-center justify-center gap-2 py-3 text-xs font-bold tracking-[0.2em] uppercase cursor-pointer disabled:opacity-50"
              >
                {isRendering ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Rendering Reel...</span>
                  </>
                ) : (
                  <>
                    <span>RENDER REEL</span>
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </div>
          )}
        </aside>
      )}

      {/* SIDE-DOCKED SHOWCASE / PLANET EXPLORER DRAWER (ZERO DEAD CLICKS ACROSS ALL UNIVERSES) */}
      {showExplorerDrawer && activeDynamicPlanet && (
        <aside
          data-explorer-drawer={activeDynamicPlanet.id}
          className="pointer-events-auto fixed right-0 bottom-0 left-0 z-30 flex max-h-[58dvh] flex-col overflow-hidden border-t border-white/12 bg-[#06070C]/90 backdrop-blur-2xl md:top-0 md:right-0 md:bottom-0 md:left-auto md:max-h-none md:w-[min(460px,42vw)] md:border-t-0 md:border-l"
        >
          <div className="border-b border-white/10 px-6 pt-5 pb-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activeDynamicPlanet.spriteUrl}
                  alt={activeDynamicPlanet.label}
                  width={44}
                  height={44}
                  className="h-11 w-11 shrink-0 object-contain"
                />
                <div>
                  <div className="font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase">
                    <span
                      style={{
                        color: importanceAccentColor(
                          activeDynamicPlanet.importance
                        ),
                      }}
                    >
                      {activeUniverseEntry?.name ?? activeUniverseId} ·{" "}
                      {activeDynamicPlanet.code}
                    </span>
                  </div>
                  <h2 className="mt-0.5 text-xl font-bold leading-tight tracking-tight uppercase text-[#F7F7F2]">
                    {activeDynamicPlanet.label}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMapInitialTab("system");
                  setMapOpen(true);
                }}
                className="glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono-tech text-[9px] font-bold uppercase text-[#00E5FF] hover:border-[#00E5FF] cursor-pointer"
              >
                <Compass className="h-3 w-3" />
                <span>MAP</span>
              </button>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#9CA3AF]">
              {activeManifestPlanet
                ? getPlanetSummary(activeManifestPlanet)
                : activeDynamicPlanet.subtitle}
            </p>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {/* Physical Telemetry Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                <div className="font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                  BODY CLASS
                </div>
                <div className="mt-1 font-mono-tech text-xs font-bold uppercase text-[#F7F7F2]">
                  {activeDynamicPlanet.bodyClass}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                <div className="font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                  STYLE MODE
                </div>
                <div className="mt-1 font-mono-tech text-xs font-bold uppercase text-[#00E5FF]">
                  {activeDynamicPlanet.styleMode}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                <div className="font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                  ORBIT · TILT
                </div>
                <div className="mt-1 font-mono-tech text-xs font-bold uppercase text-[#F7F7F2]">
                  {activeDynamicPlanet.orbitRadius.toFixed(1)} AU ·{" "}
                  {(activeManifestPlanet?.axialTilt ?? 18).toFixed(1)}°
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                <div className="font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                  SURFACE LAYERS
                </div>
                <div className="mt-1 font-mono-tech text-xs font-bold uppercase text-[#D9FF00]">
                  {activeDynamicPlanet.hasRings
                    ? "PBR + RINGS"
                    : activeDynamicPlanet.hasClouds
                      ? "PBR + CLOUDS"
                      : "PBR + CRATERS"}
                </div>
              </div>
            </div>

            {/* Orbiting Moons Selector */}
            {activeDynamicPlanet.moons.length > 0 && (
              <div className="space-y-2 border-t border-white/10 pt-4">
                <div className="font-mono-tech text-[10px] font-bold tracking-[0.18em] uppercase text-[#9CA3AF]">
                  ORBITING MOONS ({activeDynamicPlanet.moons.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeDynamicPlanet.moons.map((m) => {
                    const isFocused = activeMoon === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          handleSelectMoon(activeDynamicPlanet.id, m.id)
                        }
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono-tech text-[10px] font-bold uppercase transition-colors cursor-pointer ${
                          isFocused
                            ? "border-[#D9FF00] bg-[#D9FF00] text-[#07070A]"
                            : "border-white/15 bg-white/[0.03] text-[#F7F7F2] hover:border-[#00E5FF] hover:text-[#00E5FF]"
                        }`}
                      >
                        <Orbit className="h-3 w-3" />
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Direct EncoreCut Action (for Audio Lab in encore-core) */}
            {activeDynamicPlanet.id === "audio-lab" && (
              <div className="border-t border-white/10 pt-4">
                <button
                  type="button"
                  onClick={() => handleSelectMoon("capture", "sample-clips")}
                  className="liquid-cta flex w-full items-center justify-center gap-2 rounded-full py-3 text-xs font-bold tracking-[0.16em] uppercase cursor-pointer"
                >
                  <Music className="h-4 w-4" />
                  <span>Open Studio Audio Sync</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* Outbound Warp Corridors */}
            {outboundConnections.length > 0 && (
              <div className="space-y-2 border-t border-white/10 pt-4">
                <div className="font-mono-tech text-[10px] font-bold tracking-[0.18em] uppercase text-[#00E5FF]">
                  WARP GATE CORRIDORS
                </div>
                {outboundConnections.map((conn) => (
                  <button
                    key={conn.id}
                    type="button"
                    onClick={() =>
                      handleWarpToUniverse(conn.targetUniverse, conn.targetPlanet)
                    }
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#00E5FF]/35 bg-[#00E5FF]/[0.08] px-4 py-3 text-left transition-colors hover:border-[#00E5FF] hover:bg-[#00E5FF]/15 cursor-pointer"
                  >
                    <div>
                      <div className="font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase text-[#00E5FF]">
                        {conn.label}
                      </div>
                      <div className="mt-0.5 text-xs font-semibold text-[#F7F7F2]">
                        Jump to {conn.targetUniverse.toUpperCase()} /{" "}
                        {conn.targetPlanet.toUpperCase()}
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[#00E5FF]" />
                  </button>
                ))}
              </div>
            )}

            {/* Quick Return to Active Main App */}
            {activeUniverseId !== DEFAULT_UNIVERSE_ID && (
              <div className="border-t border-white/10 pt-4">
                <button
                  type="button"
                  onClick={() => handleWarpToUniverse(DEFAULT_UNIVERSE_ID, null)}
                  className="glass-pill flex w-full items-center justify-center gap-2 rounded-full py-2.5 font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase text-[#D9FF00] hover:border-[#D9FF00] cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Warp Back to Encore Core</span>
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* MODALS & INSPECTOR */}
      <UniverseMapModal
        open={mapOpen}
        initialTab={mapInitialTab}
        manifest={manifest}
        activeUniverseId={activeUniverseId}
        activePlanetId={activePlanet}
        activeMoonId={activeMoon}
        onClose={() => setMapOpen(false)}
        onSelectPlanet={(planetId) => handleSelectPlanet(planetId)}
        onSelectMoon={(planetId, moonId) => handleSelectMoon(planetId, moonId)}
        onWarpToUniverse={(uId, pId) => handleWarpToUniverse(uId, pId)}
      />

      <VisualTunerOverlay
        open={tunerOpen}
        onClose={() => setTunerOpen(false)}
        engineRef={solarEngineRef}
        planets={activeUniversePlanets}
      />

      <StageQrModal
        open={qrOpen}
        stageQr={stageQr}
        stageName={activeStage?.name ?? "Main Stage"}
        onClose={() => setQrOpen(false)}
      />

      <ClipInspectorDrawer
        job={inspectedJob}
        onClose={() => setInspectedJob(null)}
        onJobUpdated={(updatedJob) => {
          setJobs((prev) => upsertJob(prev, updatedJob));
          setInspectedJob(updatedJob);
        }}
      />

      <SupercutModal
        supercut={activeSupercut}
        onClose={() => setActiveSupercut(null)}
      />

      {enableOnboarding && (
        <OnboardingTour
          autoStart={!initialPlanet}
          onNavigateStation={handleTourNavigate}
        />
      )}
    </div>
  );
}
