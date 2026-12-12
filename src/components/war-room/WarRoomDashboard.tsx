"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@supabase/supabase-js";
import {
  Activity,
  ArrowUpRight,
  AudioLines,
  CheckSquare,
  ChevronDown,
  Globe,
  Layers,
  Loader2,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { BRAND_THEME } from "@/lib/brand-theme";
import type { ArtistSetting, ClipJob, SupercutRecord } from "@/lib/schema";
import { FESTIVAL_SPONSORS } from "@/lib/schema";
import {
  SpatialStageCanvas,
  type SpatialOrbitalNode,
} from "@/components/SpatialStageCanvas";
import { ClipInspectorDrawer } from "./ClipInspectorDrawer";
import { FanCrmTab } from "./FanCrmTab";
import { RightsQueueTab } from "./RightsQueueTab";
import { SponsorRoiTab } from "./SponsorRoiTab";
import { SupercutModal } from "./SupercutModal";

export interface SystemStatusSnapshot {
  realtime_mode: "supabase" | "local_sse";
  adapters: {
    gemini: { label: string; status: string };
    acrcloud: { label: string; status: string };
    deepgram: { label: string; status: string };
    deezer: { label: string; status: string };
    ffmpeg: { label: string; status: string };
  };
  supabase_public: {
    enabled: boolean;
  };
}

interface WarRoomDashboardProps {
  initialJobs: ClipJob[];
  initialArtists: ArtistSetting[];
  initialSupercuts: SupercutRecord[];
  systemStatus: SystemStatusSnapshot;
}

type WarRoomTab = "multiview" | "sponsors" | "rights" | "crm";

const STAGE_LABEL_MAP: Record<string, string> = {
  main_stage: "Main Stage",
  arena_stage: "Arena Stage",
  side_stage: "Side Stage",
};

function formatStageLabel(stageQr: string, metaLabel?: string): string {
  if (metaLabel && metaLabel.trim()) return metaLabel;
  if (STAGE_LABEL_MAP[stageQr]) return STAGE_LABEL_MAP[stageQr];
  return stageQr
    .split("_")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

export function WarRoomDashboard({
  initialJobs,
  initialArtists,
  initialSupercuts,
  systemStatus,
}: WarRoomDashboardProps) {
  const [jobs, setJobs] = useState<ClipJob[]>(initialJobs);
  const [artists, setArtists] = useState<ArtistSetting[]>(initialArtists);
  const [supercuts, setSupercuts] = useState<SupercutRecord[]>(initialSupercuts);
  const [activeTab, setActiveTab] = useState<WarRoomTab>("multiview");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [connectionState, setConnectionState] = useState<
    "Supabase Live" | "Live Sync" | "Reconnecting"
  >(
    systemStatus.realtime_mode === "supabase" ? "Supabase Live" : "Live Sync"
  );

  // Filters
  const [artistFilter, setArtistFilter] = useState("ALL");
  const [stageFilter, setStageFilter] = useState("ALL");
  const [sponsorFilter, setSponsorFilter] = useState("ALL");
  const [trackSearch, setTrackSearch] = useState("");

  // Multi-Angle Supercut selection
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [stitching, setStitching] = useState(false);
  const [supercutError, setSupercutError] = useState<string | null>(null);
  const [activeSupercut, setActiveSupercut] = useState<SupercutRecord | null>(
    null
  );

  // Clip Inspector Drawer
  const [inspectedJob, setInspectedJob] = useState<ClipJob | null>(null);

  // Realtime subscription (Supabase + Local SSE)
  useEffect(() => {
    const upsertJobInState = (incoming: ClipJob) => {
      setJobs((prev) => {
        const idx = prev.findIndex((j) => j.job_id === incoming.job_id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = incoming;
          return next;
        }
        return [incoming, ...prev];
      });
    };

    const upsertArtistInState = (incoming: ArtistSetting) => {
      setArtists((prev) => {
        const idx = prev.findIndex(
          (a) => a.artist.toLowerCase() === incoming.artist.toLowerCase()
        );
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = incoming;
          return next;
        }
        return [...prev, incoming];
      });
    };

    const es = new EventSource("/api/events/stream");
    es.onopen = () => {
      if (systemStatus.realtime_mode !== "supabase") {
        setConnectionState("Live Sync");
      }
    };
    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data) as {
          type: string;
          payload: unknown;
        };
        if (
          parsed.type === "job:insert" ||
          parsed.type === "job:update" ||
          parsed.type === "job:created" ||
          parsed.type === "job:updated"
        ) {
          const updatedJob = parsed.payload as ClipJob;
          upsertJobInState(updatedJob);
          setInspectedJob((cur) =>
            cur?.job_id === updatedJob.job_id ? updatedJob : cur
          );
        } else if (
          parsed.type === "artist:update" ||
          parsed.type === "artist:updated"
        ) {
          upsertArtistInState(parsed.payload as ArtistSetting);
        } else if (parsed.type === "supercut:created") {
          const sc = parsed.payload as SupercutRecord;
          setSupercuts((prev) =>
            prev.some((s) => s.supercut_id === sc.supercut_id)
              ? prev
              : [sc, ...prev]
          );
        }
      } catch {
        // Ignore malformed frame
      }
    };
    es.onerror = () => {
      if (systemStatus.realtime_mode !== "supabase") {
        setConnectionState("Reconnecting");
      }
    };

    let cleanupSupabase: (() => void) | undefined;
    const sbUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const sbAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (sbUrl && sbAnon) {
      try {
        const sb = createClient(sbUrl, sbAnon);
        const channel = sb
          .channel("war-room")
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "clip_jobs" },
            (payload) => {
              if (payload.new && typeof payload.new === "object") {
                upsertJobInState(payload.new as ClipJob);
              }
            }
          )
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "artist_settings" },
            (payload) => {
              if (payload.new && typeof payload.new === "object") {
                upsertArtistInState(payload.new as ArtistSetting);
              }
            }
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") {
              setConnectionState("Supabase Live");
            }
          });
        cleanupSupabase = () => {
          void sb.removeChannel(channel);
        };
      } catch {
        // SSE remains active
      }
    }

    return () => {
      es.close();
      cleanupSupabase?.();
    };
  }, [systemStatus.realtime_mode]);

  const kpis = useMemo(() => {
    const active = jobs.filter((j) => !j.meta?.rejected);
    const scored = active.filter(
      (j) => j.status !== "processing" && j.status !== "failed"
    );
    const avgViral =
      scored.length > 0
        ? Math.round(
            scored.reduce((s, j) => s + j.video_analysis.viral_score, 0) /
              scored.length
          )
        : 0;
    const reviewCount = active.filter(
      (j) =>
        j.status !== "processing" &&
        j.status !== "failed" &&
        (j.status === "needs_review" ||
          j.outputs.artist_approval === "pending_review")
    ).length;
    const optedInFans = active.filter(
      (j) =>
        j.status !== "failed" &&
        j.fan.ugc_consent &&
        Boolean(j.fan.contact.trim())
    ).length;
    return {
      totalClips: active.length,
      avgViral,
      reviewCount,
      optedInFans,
    };
  }, [jobs]);

  const artistOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const j of jobs) {
      if (j.meta?.rejected) continue;
      const name = j.audio_match.artist.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!map.has(key)) map.set(key, name);
    }
    return ["ALL", ...Array.from(map.values())];
  }, [jobs]);

  const stageOptions = useMemo(
    () => [
      "ALL",
      ...Array.from(
        new Set(jobs.filter((j) => !j.meta?.rejected).map((j) => j.fan.stage_qr))
      ),
    ],
    [jobs]
  );

  const sponsorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const sp of FESTIVAL_SPONSORS) {
      map.set(sp.toLowerCase(), sp);
    }
    for (const j of jobs) {
      if (j.meta?.rejected) continue;
      for (const sp of j.video_analysis.detected_sponsors) {
        const name = sp.brand.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (!map.has(key)) map.set(key, name);
      }
    }
    return Array.from(map.values());
  }, [jobs]);

  const multiviewJobs = useMemo(() => {
    const q = trackSearch.trim().toLowerCase();
    return jobs
      .filter((j) => !j.meta?.rejected)
      .filter((j) =>
        artistFilter === "ALL"
          ? true
          : j.audio_match.artist.trim().toLowerCase() ===
            artistFilter.trim().toLowerCase()
      )
      .filter((j) =>
        stageFilter === "ALL" ? true : j.fan.stage_qr === stageFilter
      )
      .filter((j) =>
        sponsorFilter === "ALL"
          ? true
          : j.video_analysis.detected_sponsors.some(
              (s) => s.brand.toLowerCase() === sponsorFilter.toLowerCase()
            )
      )
      .filter((j) =>
        !q
          ? true
          : j.audio_match.track_title.toLowerCase().includes(q) ||
            j.audio_match.artist.toLowerCase().includes(q)
      )
      .sort(
        (a, b) => b.video_analysis.viral_score - a.video_analysis.viral_score
      );
  }, [artistFilter, jobs, sponsorFilter, stageFilter, trackSearch]);

  // 3D Orbital Radar Clip Satellites (clicking any 3D node opens its Clip Inspector!)
  const radarNodes = useMemo<SpatialOrbitalNode[]>(
    () =>
      jobs
        .filter((j) => !j.meta?.rejected)
        .slice(0, 12)
        .map((job, idx) => {
          const isNeedsReview =
            job.status === "needs_review" ||
            job.outputs.artist_approval === "pending_review";
          const isSelected = selectedIds.includes(job.job_id);
          return {
            id: job.job_id,
            label: `${job.audio_match.artist} (${job.video_analysis.viral_score})`,
            sublabel: `${job.audio_match.track_title} • ${formatStageLabel(job.fan.stage_qr, job.meta?.stage_label)}`,
            color: isSelected
              ? BRAND_THEME.cyan
              : isNeedsReview
                ? BRAND_THEME.coral
                : BRAND_THEME.volt,
            active: isSelected || inspectedJob?.job_id === job.job_id,
            orbitRadius: 2.45 + (idx % 3) * 0.55,
            orbitSpeed: 0.16 + (idx % 4) * 0.04,
            orbitTilt: ((idx % 3) - 1) * 0.45,
          };
        }),
    [inspectedJob?.job_id, jobs, selectedIds]
  );

  const selectedTrackKey = useMemo(() => {
    if (selectedIds.length === 0) return null;
    const first = jobs.find((j) => j.job_id === selectedIds[0]);
    if (!first) return null;
    return `${first.audio_match.artist}::${first.audio_match.track_title}`.toLowerCase();
  }, [jobs, selectedIds]);

  const toggleSelectForSupercut = (job: ClipJob) => {
    setSupercutError(null);
    const key = `${job.audio_match.artist}::${job.audio_match.track_title}`.toLowerCase();
    if (selectedIds.includes(job.job_id)) {
      setSelectedIds((prev) => prev.filter((id) => id !== job.job_id));
      return;
    }
    if (selectedTrackKey && selectedTrackKey !== key) {
      setSupercutError(
        "Select clips from the same song to stitch a Multi-Angle Supercut."
      );
      return;
    }
    if (selectedIds.length >= 5) {
      setSupercutError("Maximum 5 fan angles per Supercut.");
      return;
    }
    setSelectedIds((prev) => [...prev, job.job_id]);
  };

  const handleStitchSupercut = async () => {
    if (selectedIds.length < 2) return;
    setStitching(true);
    setSupercutError(null);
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
        throw new Error(data.error || "Failed to stitch Multi-Angle Supercut");
      }
      setSupercuts((prev) =>
        prev.some((s) => s.supercut_id === data.supercut!.supercut_id)
          ? prev
          : [data.supercut!, ...prev]
      );
      setActiveSupercut(data.supercut);
      setSelectedIds([]);
    } catch (err) {
      setSupercutError(
        err instanceof Error ? err.message : "Supercut stitch failed."
      );
    } finally {
      setStitching(false);
    }
  };

  const handleToggleArtistReview = async (
    artist: string,
    manualReviewRequired: boolean
  ) => {
    const res = await fetch("/api/artists", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        artist,
        manual_review_required: manualReviewRequired,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { artist: ArtistSetting };
      setArtists((prev) =>
        prev.map((a) =>
          a.artist.toLowerCase() === data.artist.artist.toLowerCase()
            ? data.artist
            : a
        )
      );
    }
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
    if (res.ok) {
      const data = (await res.json()) as { job: ClipJob };
      setJobs((prev) =>
        prev.map((j) => (j.job_id === data.job.job_id ? data.job : j))
      );
      setInspectedJob((cur) =>
        cur?.job_id === data.job.job_id ? data.job : cur
      );
      if (action === "reject") {
        setSelectedIds((prev) => prev.filter((id) => id !== jobId));
      }
    }
  };

  const adapterPills = [
    systemStatus.adapters.gemini,
    systemStatus.adapters.acrcloud,
    systemStatus.adapters.deepgram,
    systemStatus.adapters.deezer,
    systemStatus.adapters.ffmpeg,
  ];

  const handleOpenTab = (tab: WarRoomTab) => {
    setActiveTab(tab);
    setDrawerOpen(true);
  };

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden">
      {/* Full-Viewport Interactive 3D Spatial Radar Globe & Orbital Clip Nodes */}
      <SpatialStageCanvas
        mode="war-room"
        nodes={radarNodes}
        onNodeSelect={(jobId) => {
          const found = jobs.find((j) => j.job_id === jobId);
          if (found) setInspectedJob(found);
        }}
        dockShift={drawerOpen ? "left" : "center"}
        accentHex={BRAND_THEME.cyan}
      />

      {/* Minimal Floating Spatial HUD Frame */}
      <div className="pointer-events-none relative z-10 mx-auto flex min-h-screen max-w-[1440px] flex-col justify-between px-4 py-4 sm:px-6 sm:py-5">
        {/* HUD 1: Ultra-Minimal Top Floating Glass Bar */}
        <header className="liquid-nav pointer-events-auto flex items-center justify-between gap-2 rounded-full px-3.5 py-2 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#D9FF00]/16 text-[#D9FF00] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
              <AudioLines className="h-3.5 w-3.5" />
            </span>
            <span className="whitespace-nowrap text-[13px] font-bold tracking-tight uppercase text-[#F7F7F2] sm:text-sm">
              ENCORECUT
            </span>
            <span className="hidden h-3.5 w-px bg-white/15 sm:block" />
            <span className="hidden font-mono-tech text-xs font-bold tracking-[0.18em] uppercase text-[#D9FF00] sm:inline">
              WAR ROOM
            </span>
            <span className="hidden items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-0.5 font-mono-tech text-[10px] font-semibold text-[#9CA3AF] md:inline-flex">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connectionState === "Reconnecting"
                    ? "bg-[#FF4D1C]"
                    : "animate-pulse bg-[#D9FF00]"
                }`}
              />
              {connectionState}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <details className="group relative">
              <summary className="glass-pill inline-flex list-none items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold text-[#9CA3AF] hover:text-[#F7F7F2] cursor-pointer">
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#00E5FF]" />
                <span className="hidden sm:inline">Pipeline</span>
                <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
              </summary>
              <div className="glass-modal absolute right-0 z-40 mt-3 w-64 rounded-2xl p-4">
                <div className="mb-2.5 font-mono-tech text-[10px] font-bold uppercase tracking-[0.18em] text-[#9CA3AF]">
                  Pipeline Services
                </div>
                <div className="space-y-2">
                  {adapterPills.map((pill) => {
                    const isLive = pill.status.startsWith("LIVE");
                    return (
                      <div
                        key={pill.label}
                        className="flex items-center justify-between text-xs"
                      >
                        <span className="text-[#F7F7F2]">{pill.label}</span>
                        <span
                          className={`font-mono-tech text-[10px] font-bold ${
                            isLive ? "text-[#D9FF00]" : "text-[#9CA3AF]"
                          }`}
                        >
                          {pill.status}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </details>

            <Link
              href="/"
              className="inline-flex items-center gap-1 rounded-full bg-[#D9FF00] px-3.5 py-1.5 text-[11px] font-bold uppercase text-[#07070A] hover:bg-[#EAFF66] transition-colors"
            >
              <span>Fan Stage</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </header>

        {/* HUD 2: Main Spatial Split — Open 3D Radar Left + Sleek Floating Liquid-Glass Workspace Drawer Right */}
        <div className="my-4 flex flex-1 flex-col justify-between gap-4 lg:flex-row lg:items-stretch">
          {/* Open 3D Spatial Radar Info Column (completely transparent over 3D WebGL Globe) */}
          <div className="flex flex-col justify-between py-2 lg:w-[36%]">
            <div className="space-y-3">
              <div className="font-mono-tech inline-flex items-center gap-2 text-[10px] font-bold tracking-[0.22em] uppercase text-[#00E5FF]">
                <Globe className="h-3.5 w-3.5" />
                <span>3D Spatial Telemetry Radar</span>
              </div>
              <h1 className="text-3xl font-bold leading-[0.94] tracking-[-0.03em] uppercase text-[#F7F7F2] drop-shadow-[0_4px_24px_rgba(0,0,0,0.85)] sm:text-4xl">
                STAGE RADAR
              </h1>

              {/* Minimal Hairline Telemetry Readout (Zero Boxes!) */}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 font-mono-tech text-xs">
                <div>
                  <span className="text-[#9CA3AF]">REELS </span>
                  <span className="font-bold text-[#F7F7F2]">
                    {kpis.totalClips}
                  </span>
                </div>
                <div>
                  <span className="text-[#9CA3AF]">AVG </span>
                  <span className="font-bold text-[#D9FF00]">
                    {kpis.avgViral}
                  </span>
                </div>
                <div>
                  <span className="text-[#9CA3AF]">FANS </span>
                  <span className="font-bold text-[#00E5FF]">
                    {kpis.optedInFans}
                  </span>
                </div>
                <div>
                  <span className="text-[#9CA3AF]">REVIEW </span>
                  <span
                    className={`font-bold ${
                      kpis.reviewCount > 0 ? "text-[#FF4D1C]" : "text-[#D9FF00]"
                    }`}
                  >
                    {kpis.reviewCount}
                  </span>
                </div>
              </div>
            </div>

            <div className="hidden lg:block">
              <span className="glass-overlay-pill inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                <span className="h-2 w-2 rounded-full bg-[#D9FF00]" />
                Drag Globe to Orbit • Click Any 3D Node to Inspect
              </span>
            </div>
          </div>

          {/* Sleek Translucent Slide-Over Glass Workspace Drawer (keeps 3D Radar refracting behind it!) */}
          {drawerOpen && (
            <section className="glass-panel pointer-events-auto flex max-h-[calc(100vh-172px)] w-full flex-col overflow-hidden lg:w-[62%]">
              {/* Drawer Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-tech text-xs font-bold tracking-[0.18em] uppercase text-[#D9FF00]">
                    {activeTab === "multiview"
                      ? "Clips & Supercut"
                      : activeTab === "sponsors"
                        ? "Sponsors & ROI"
                        : activeTab === "rights"
                          ? `Approvals (${kpis.reviewCount})`
                          : `Fan CRM (${kpis.optedInFans})`}
                  </span>
                  {activeTab === "multiview" && supercuts.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {supercuts.map((sc) => (
                        <button
                          key={sc.supercut_id}
                          type="button"
                          onClick={() => setActiveSupercut(sc)}
                          className="glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold text-[#00E5FF] cursor-pointer"
                        >
                          <Layers className="h-3 w-3" />
                          {sc.artist} ({sc.source_job_ids.length})
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[#9CA3AF] hover:text-white cursor-pointer"
                  aria-label="Hide Workspace Drawer to View 3D Radar"
                >
                  <X className="pointer-events-none h-3.5 w-3.5" />
                  <span>3D Radar</span>
                </button>
              </div>

              {/* Drawer Scrollable Body */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5">
                {activeTab === "multiview" && (
                  <div className="space-y-4">
                    {/* Compact Filter & Supercut Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label="Filter by Artist"
                          value={artistFilter}
                          onChange={(e) => setArtistFilter(e.target.value)}
                          className="glass-pill rounded-full px-3 py-1.5 text-[11px] font-medium text-[#F7F7F2] focus:border-[#D9FF00] focus:outline-none"
                        >
                          {artistOptions.map((a) => (
                            <option
                              key={a}
                              value={a}
                              className="bg-[#0B0D14] text-[#F7F7F2]"
                            >
                              {a === "ALL" ? "All Artists" : a}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label="Filter by Stage"
                          value={stageFilter}
                          onChange={(e) => setStageFilter(e.target.value)}
                          className="glass-pill rounded-full px-3 py-1.5 text-[11px] font-medium text-[#F7F7F2] focus:border-[#D9FF00] focus:outline-none"
                        >
                          {stageOptions.map((s) => (
                            <option
                              key={s}
                              value={s}
                              className="bg-[#0B0D14] text-[#F7F7F2]"
                            >
                              {s === "ALL" ? "All Stages" : formatStageLabel(s)}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label="Filter by Sponsor"
                          value={sponsorFilter}
                          onChange={(e) => setSponsorFilter(e.target.value)}
                          className="glass-pill rounded-full px-3 py-1.5 text-[11px] font-medium text-[#F7F7F2] focus:border-[#D9FF00] focus:outline-none"
                        >
                          <option
                            value="ALL"
                            className="bg-[#0B0D14] text-[#F7F7F2]"
                          >
                            All Sponsors
                          </option>
                          {sponsorOptions.map((sp) => (
                            <option
                              key={sp}
                              value={sp}
                              className="bg-[#0B0D14] text-[#F7F7F2]"
                            >
                              {sp}
                            </option>
                          ))}
                        </select>

                        <input
                          type="text"
                          value={trackSearch}
                          onChange={(e) => setTrackSearch(e.target.value)}
                          placeholder="Search track..."
                          className="glass-inset w-36 rounded-full px-3 py-1.5 text-[11px] text-[#F7F7F2] placeholder-[#636878] focus:border-[#D9FF00] focus:outline-none"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        {selectedIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedIds([]);
                              setSupercutError(null);
                            }}
                            className="text-[11px] text-[#9CA3AF] hover:text-white cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={selectedIds.length < 2 || stitching}
                          onClick={handleStitchSupercut}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[11px] font-bold transition-all ${
                            selectedIds.length >= 2 && !stitching
                              ? "liquid-cta cursor-pointer"
                              : "border border-white/10 bg-white/[0.04] text-[#636878] cursor-not-allowed"
                          }`}
                        >
                          {stitching ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin" />
                              Stitching...
                            </>
                          ) : (
                            <>
                              <Layers className="h-3 w-3" />
                              Stitch Supercut ({selectedIds.length}/5)
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {supercutError && (
                      <div className="rounded-xl border border-[#FF4D1C]/50 bg-[#FF4D1C]/10 px-3.5 py-2 text-xs text-[#FF4D1C]">
                        {supercutError}
                      </div>
                    )}

                    {/* Clean 3-Column 9:16 Media Grid inside Translucent Drawer */}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                      {multiviewJobs.map((job) => {
                        const isSelected = selectedIds.includes(job.job_id);
                        const isProcessing = job.status === "processing";

                        return (
                          <article
                            key={job.job_id}
                            className={`flex flex-col overflow-hidden rounded-2xl border bg-black/75 transition-all ${
                              isSelected
                                ? "border-[#D9FF00] ring-1 ring-[#D9FF00]/50"
                                : "border-white/14 hover:border-white/30"
                            }`}
                          >
                            <div className="relative aspect-[9/16] w-full bg-black">
                              <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-14 bg-gradient-to-b from-black/80 via-black/30 to-transparent" />
                              <div className="pointer-events-none absolute top-2 right-2 left-2 z-10 flex items-center justify-between gap-1.5">
                                <button
                                  type="button"
                                  disabled={isProcessing}
                                  onClick={() => toggleSelectForSupercut(job)}
                                  className={`pointer-events-auto glass-overlay-pill inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium cursor-pointer disabled:opacity-40 ${
                                    isSelected
                                      ? "border-[#D9FF00] text-[#D9FF00]"
                                      : "text-[#F7F7F2]"
                                  }`}
                                >
                                  {isSelected ? (
                                    <CheckSquare className="h-3 w-3 text-[#D9FF00]" />
                                  ) : (
                                    <Square className="h-3 w-3 text-white/60" />
                                  )}
                                  <span className="font-mono-tech">
                                    {job.job_id}
                                  </span>
                                </button>
                                <span
                                  className={`glass-overlay-pill font-mono-tech rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                    isProcessing
                                      ? "text-[#FF4D1C]"
                                      : "text-[#D9FF00]"
                                  }`}
                                >
                                  {isProcessing
                                    ? "Render"
                                    : `${job.video_analysis.viral_score}`}
                                </span>
                              </div>

                              {job.outputs.rendered_reel_url ? (
                                <video
                                  src={job.outputs.rendered_reel_url}
                                  controls
                                  playsInline
                                  preload="metadata"
                                  className="h-full w-full bg-black object-contain"
                                />
                              ) : (
                                <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[#D9FF00]">
                                  <Activity className="h-5 w-5 animate-pulse" />
                                  <span>Mastering...</span>
                                </div>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-white/[0.04] px-3 py-2.5">
                              <div className="min-w-0">
                                <div className="truncate text-xs font-bold uppercase text-[#F7F7F2]">
                                  {job.audio_match.artist}
                                </div>
                                <div className="truncate text-[10px] text-[#9CA3AF]">
                                  {job.audio_match.track_title}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setInspectedJob(job)}
                                className="glass-pill shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold text-[#F7F7F2] hover:bg-[#D9FF00] hover:text-[#07070A] transition-colors cursor-pointer"
                              >
                                Inspect
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                )}

                {activeTab === "sponsors" && <SponsorRoiTab jobs={jobs} />}

                {activeTab === "rights" && (
                  <RightsQueueTab
                    jobs={jobs}
                    artists={artists}
                    onToggleArtistReview={handleToggleArtistReview}
                    onModerationAction={handleModerationAction}
                    onInspect={setInspectedJob}
                  />
                )}

                {activeTab === "crm" && <FanCrmTab jobs={jobs} />}
              </div>
            </section>
          )}
        </div>

        {/* HUD 3: Bottom Floating Liquid-Glass Workspace Dock */}
        <footer className="pointer-events-auto flex justify-center">
          <nav
            aria-label="War Room Workspace Dock"
            className="liquid-nav inline-flex flex-wrap items-center justify-center gap-1 rounded-full p-1.5"
          >
            {[
              { id: "multiview" as const, label: "Clips & Supercut" },
              { id: "sponsors" as const, label: "Sponsors & ROI" },
              {
                id: "rights" as const,
                label: `Approvals (${kpis.reviewCount})`,
              },
              { id: "crm" as const, label: `Fan CRM (${kpis.optedInFans})` },
            ].map((tab) => {
              const active = drawerOpen && activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleOpenTab(tab.id)}
                  className={`rounded-full px-3.5 py-1.5 text-[11px] font-bold tracking-wide transition-all cursor-pointer sm:px-4 ${
                    active
                      ? "bg-[#D9FF00] text-[#07070A]"
                      : "text-[#9CA3AF] hover:text-[#F7F7F2]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-bold transition-all cursor-pointer ${
                !drawerOpen
                  ? "bg-[#00E5FF] text-[#07070A]"
                  : "text-[#00E5FF] hover:bg-white/10"
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              <span>{drawerOpen ? "Radar Only" : "3D Radar Active"}</span>
            </button>
          </nav>
        </footer>
      </div>

      {/* Drawers & Modals */}
      <ClipInspectorDrawer
        job={inspectedJob}
        onClose={() => setInspectedJob(null)}
        onJobUpdated={(updatedJob) => {
          setJobs((prev) =>
            prev.map((j) => (j.job_id === updatedJob.job_id ? updatedJob : j))
          );
          setInspectedJob(updatedJob);
        }}
      />
      <SupercutModal
        supercut={activeSupercut}
        onClose={() => setActiveSupercut(null)}
      />
    </div>
  );
}
