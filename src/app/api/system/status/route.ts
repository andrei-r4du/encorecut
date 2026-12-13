import { resolveFfmpegBinaries } from "@/lib/ffmpeg/binaries";
import { getStockFootageAdapterStatus } from "@/lib/pipeline/stock-footage";
import { jsonNoStore } from "@/lib/social/http";
import { getStoreMode } from "@/lib/store";
import { loadStageTimetable } from "@/lib/timetable";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    let ffmpegMode: "LIVE (SYSTEM)" | "LIVE (STATIC)" | "UNAVAILABLE" =
      "UNAVAILABLE";
    try {
      const bins = resolveFfmpegBinaries();
      ffmpegMode =
        bins.source.ffmpeg === "system" ? "LIVE (SYSTEM)" : "LIVE (STATIC)";
    } catch {
      ffmpegMode = "UNAVAILABLE";
    }

    const timetable = loadStageTimetable();

    return jsonNoStore({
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
          status: ffmpegMode,
        },
        stock_footage: getStockFootageAdapterStatus(),
      },
      supabase_public: {
        enabled: Boolean(
          process.env.NEXT_PUBLIC_SUPABASE_URL &&
            process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
        ),
      },
      timetable,
    });
  } catch {
    return jsonNoStore({ error: "System status unavailable." }, 500);
  }
}
