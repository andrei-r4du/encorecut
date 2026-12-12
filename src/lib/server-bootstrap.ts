import { resolveFfmpegBinaries } from "@/lib/ffmpeg/binaries";
import { getStockFootageAdapterStatus } from "@/lib/pipeline/stock-footage";
import {
  getStoreMode,
  listArtistSettings,
  listClipJobs,
  listSupercuts,
} from "@/lib/store";
import { loadStageTimetable } from "@/lib/timetable";
import type { ArtistSetting, ClipJob, SupercutRecord } from "@/lib/schema";
import type { StageTimetable } from "@/lib/timetable";

export interface SystemStatusSnapshot {
  realtime_mode: "supabase" | "local_sse";
  adapters: {
    gemini: { label: string; status: string };
    acrcloud: { label: string; status: string };
    deepgram: { label: string; status: string };
    deezer: { label: string; status: string };
    ffmpeg: { label: string; status: string };
    stock_footage?: { label: string; status: string };
  };
  supabase_public: {
    enabled: boolean;
  };
}

export interface SolarAppBootstrap {
  timetable: StageTimetable;
  initialJobs: ClipJob[];
  initialArtists: ArtistSetting[];
  initialSupercuts: SupercutRecord[];
  systemStatus: SystemStatusSnapshot;
}

export async function loadSolarAppBootstrap(): Promise<SolarAppBootstrap> {
  const timetable = loadStageTimetable();
  const [initialJobs, initialArtists, initialSupercuts] = await Promise.all([
    listClipJobs(),
    listArtistSettings(),
    listSupercuts(),
  ]);

  let ffmpegStatus = "UNAVAILABLE";
  try {
    const bins = resolveFfmpegBinaries();
    ffmpegStatus =
      bins.source.ffmpeg === "system" ? "LIVE (SYSTEM)" : "LIVE (STATIC)";
  } catch {
    ffmpegStatus = "UNAVAILABLE";
  }

  const systemStatus: SystemStatusSnapshot = {
    realtime_mode: getStoreMode(),
    adapters: {
      gemini: {
        label: process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
        status: process.env.GEMINI_API_KEY?.trim() ? "LIVE" : "FALLBACK",
      },
      acrcloud: {
        label: "ACRCloud",
        status:
          process.env.ACRCLOUD_HOST?.trim() &&
          process.env.ACRCLOUD_ACCESS_KEY?.trim() &&
          process.env.ACRCLOUD_ACCESS_SECRET?.trim()
            ? "LIVE"
            : "FALLBACK",
      },
      deepgram: {
        label: "Deepgram Nova-3",
        status: process.env.DEEPGRAM_API_KEY?.trim() ? "LIVE" : "FALLBACK",
      },
      deezer: {
        label: "Deezer 30s API",
        status: process.env.ENCORECUT_OFFLINE === "1" ? "FALLBACK" : "LIVE",
      },
      ffmpeg: {
        label: "FFmpeg 9:16 Engine",
        status: ffmpegStatus,
      },
      stock_footage: getStockFootageAdapterStatus(),
    },
    supabase_public: {
      enabled: Boolean(
        process.env.NEXT_PUBLIC_SUPABASE_URL &&
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
      ),
    },
  };

  return {
    timetable,
    initialJobs,
    initialArtists,
    initialSupercuts,
    systemStatus,
  };
}
