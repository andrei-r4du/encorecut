import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { ClipJobSchema } from "@/lib/schema";
import { getClipJob, updateClipJob } from "@/lib/store";
import { getSlotByArtist, getSlotByStageQr, getStageByQr } from "@/lib/timetable";
import { resolveStudioPreview } from "@/lib/pipeline/audio-match";
import {
  alignRawWithStudioPreview,
  type AcousticSyncStatus,
} from "@/lib/pipeline/audio-sync";
import {
  renderVerticalReel,
  type AudioMixMode,
} from "@/lib/pipeline/render-reel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveLocalRawVideoPath(rawUrl: string): string | null {
  const filename = path.basename(rawUrl.split("?")[0] || "");
  if (!filename || filename === "." || filename === ".." || filename.includes("..")) {
    return null;
  }
  const candidates = [
    path.join(process.cwd(), "data", "runtime", "raw", filename),
    path.join(process.cwd(), "public", "seed", "raw", filename),
  ];
  for (const c of candidates) {
    if (fs.existsSync(/*turbopackIgnore: true*/ c) && fs.statSync(/*turbopackIgnore: true*/ c).isFile()) {
      return c;
    }
  }
  return null;
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const job = await getClipJob(id);
  if (!job) {
    return NextResponse.json({ error: "ClipJob not found" }, { status: 404 });
  }
  return NextResponse.json({ job });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const existing = await getClipJob(id);
  if (!existing) {
    return NextResponse.json({ error: "ClipJob not found" }, { status: 404 });
  }

  let body: {
    action?: "approve" | "reject" | "reprocess";
    audio_mode?: AudioMixMode;
    crowd_bed_pct?: number;
    sync_offset_sec?: number;
    force_studio_replace?: boolean;
    override_artist?: string;
    override_track_title?: string;
    override_preview_url?: string;
    override_cover_medium?: string;
    override_cover_xl?: string;
    override_stream_url?: string;
  };
  try {
    const parsedJson: unknown = await req.json();
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object." },
        { status: 400 }
      );
    }
    body = parsedJson as typeof body;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  if (body.action === "reprocess") {
    const overrideFields = [
      "override_artist",
      "override_track_title",
      "override_preview_url",
      "override_cover_medium",
      "override_cover_xl",
      "override_stream_url",
    ] as const;
    const rawObj = body as Record<string, unknown>;
    const cleanOverrides: Partial<Record<(typeof overrideFields)[number], string>> = {};
    for (const field of overrideFields) {
      const val = rawObj[field];
      if (val !== undefined && val !== null) {
        if (typeof val !== "string") {
          return NextResponse.json(
            { error: `Field "${field}" must be a string.` },
            { status: 400 }
          );
        }
        const trimmed = val.trim();
        if (trimmed) cleanOverrides[field] = trimmed;
      }
    }

    try {
      const rawVideoPath = resolveLocalRawVideoPath(existing.outputs.raw_video_url);
      if (!rawVideoPath) {
        return NextResponse.json(
          { error: "Source raw clip is no longer available on disk." },
          { status: 404 }
        );
      }

      const targetArtist = cleanOverrides.override_artist || existing.audio_match.artist;
      const targetTrack =
        cleanOverrides.override_track_title || existing.audio_match.track_title;
      const stage = getStageByQr(existing.fan.stage_qr);
      const fallbackSlot =
        getSlotByArtist(targetArtist) ?? getSlotByStageQr(stage.stage_qr);

      const preview = await resolveStudioPreview(
        targetArtist,
        targetTrack,
        fallbackSlot,
        cleanOverrides.override_preview_url,
        {
          albumCoverMedium: cleanOverrides.override_cover_medium,
          albumCoverXl: cleanOverrides.override_cover_xl,
          streamUrl: cleanOverrides.override_stream_url,
        }
      );

      const requestedMode: AudioMixMode =
        body.audio_mode === "eq_master" ||
        body.audio_mode === "replace" ||
        body.audio_mode === "blend"
          ? body.audio_mode
          : "replace";
      let effectiveMode: AudioMixMode = requestedMode;
      let crowdBedPct =
        typeof body.crowd_bed_pct === "number" && Number.isFinite(body.crowd_bed_pct)
          ? Math.max(0, Math.min(25, Math.round(body.crowd_bed_pct)))
          : requestedMode === "blend"
            ? 15
            : 0;

      let peakStartSec = existing.video_analysis.peak_start_sec;
      let peakEndSec = existing.video_analysis.peak_end_sec;
      let syncOffsetSec = existing.audio_match.sync_offset_sec || 0;
      let syncStatus: AcousticSyncStatus = "eq_original";
      let syncConfidence = 1.0;
      let syncNote =
        "Original live concert audio preserved in exact 1:1 lip-sync with 5-band Rescue EQ & -14 LUFS mastering.";
      let syncTempoRatio = 1.0;
      let allowShortOverlap = false;

      if (effectiveMode !== "eq_master") {
        if (
          typeof body.sync_offset_sec === "number" &&
          Number.isFinite(body.sync_offset_sec) &&
          body.sync_offset_sec >= 0
        ) {
          syncOffsetSec = Number(body.sync_offset_sec.toFixed(2));
          syncStatus = "manual_offset";
          syncConfidence = 0.9;
          syncNote = `Manual studio sync offset applied at +${syncOffsetSec.toFixed(2)}s.`;
        } else {
          const syncRes = await alignRawWithStudioPreview({
            rawVideoPath,
            studioPreviewPath: preview.filePath,
            desiredPeakStartSec: existing.video_analysis.peak_start_sec,
            desiredPeakEndSec: existing.video_analysis.peak_end_sec,
          });
          syncConfidence = syncRes.confidence;
          syncNote = syncRes.note;
          syncTempoRatio = syncRes.tempoRatio;

          if (syncRes.matched) {
            syncStatus = "locked";
            peakStartSec = syncRes.recommendedPeakStartSec;
            peakEndSec = syncRes.recommendedPeakEndSec;
            syncOffsetSec = syncRes.syncOffsetSec;
            allowShortOverlap = true;
          } else if (body.force_studio_replace) {
            syncStatus = "manual_offset";
            syncOffsetSec = Math.max(0, syncRes.syncOffsetSec);
            syncNote = `Forced studio preview swap at +${syncOffsetSec.toFixed(2)}s (low overlap confidence ${(syncRes.confidence * 100).toFixed(0)}%).`;
          } else {
            syncStatus = "outside_preview_window";
            effectiveMode = "eq_master";
            crowdBedPct = 100;
            syncOffsetSec = 0;
          }
        }
      } else {
        syncOffsetSec = 0;
      }

      const reelsDir = path.join(process.cwd(), "data", "runtime", "reels");
      fs.mkdirSync(reelsDir, { recursive: true });
      const newFilename = `${existing.job_id}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}.mp4`;
      const reelPath = path.join(reelsDir, newFilename);

      const rendered = await renderVerticalReel({
        rawVideoPath,
        studioPreviewPath: preview.filePath,
        outputPath: reelPath,
        artist: targetArtist,
        trackTitle: targetTrack,
        stageTag: stage.short_tag,
        peakStartSec,
        peakEndSec,
        syncOffsetSec,
        kineticCaptions: existing.meta?.kinetic_captions ?? [],
        allowStockBroll: false,
        isUserUpload: true,
        audioMode: effectiveMode,
        crowdBedPct,
        audioMastering: true,
        allowShortOverlap,
        studioTempoRatio: syncTempoRatio,
      });

      const now = new Date().toISOString();
      const updated = ClipJobSchema.parse({
        ...existing,
        status: "completed",
        audio_match: {
          ...existing.audio_match,
          artist: targetArtist,
          track_title: targetTrack,
          confidence: 0.96,
          sync_offset_sec: syncOffsetSec,
          studio_preview_url: preview.url,
        },
        video_analysis: {
          ...existing.video_analysis,
          peak_start_sec: peakStartSec,
          peak_end_sec: peakEndSec,
        },
        outputs: {
          ...existing.outputs,
          rendered_reel_url: `/api/media/reels/${newFilename}`,
          artist_approval: "auto_approved",
        },
        meta: {
          ...existing.meta,
          updated_at: now,
          album_cover_medium:
            preview.albumCoverMedium ?? existing.meta?.album_cover_medium,
          album_cover_xl: preview.albumCoverXl ?? existing.meta?.album_cover_xl,
          stream_url: preview.streamUrl ?? existing.meta?.stream_url,
          duration_sec: rendered.durationSec,
          audio_mode: rendered.audioMode,
          crowd_bed_pct: rendered.crowdBedPct,
          audio_mastering: true,
          mastering_chain: rendered.masteringChain,
          raw_mean_db: rendered.rawMeanDb,
          raw_peak_db: rendered.rawPeakDb,
          mastered_mean_db: rendered.masteredMeanDb,
          mastered_peak_db: rendered.masteredPeakDb,
          sync_status: syncStatus,
          sync_confidence: syncConfidence,
          sync_note: syncNote,
          sync_tempo_ratio: syncTempoRatio,
          track_override_used: true,
          detection_source: "war_room_live_search_override",
        },
      });

      const saved = await updateClipJob(updated);
      return NextResponse.json({ job: saved });
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Failed to re-master clip.",
        },
        { status: 500 }
      );
    }
  }

  if (body.action !== "approve" && body.action !== "reject") {
    return NextResponse.json(
      { error: 'Action must be "approve", "reject", or "reprocess".' },
      { status: 400 }
    );
  }

  try {
    const now = new Date().toISOString();
    const updated = ClipJobSchema.parse(
      body.action === "approve"
        ? {
            ...existing,
            status: "completed",
            outputs: {
              ...existing.outputs,
              artist_approval: "auto_approved",
            },
            meta: {
              ...existing.meta,
              updated_at: now,
              approved_at: now,
              rejected: false,
              review_reason: undefined,
            },
          }
        : {
            ...existing,
            status: "failed",
            outputs: {
              ...existing.outputs,
              artist_approval: "pending_review",
            },
            meta: {
              ...existing.meta,
              updated_at: now,
              rejected: true,
              review_reason: "Rejected by Artist / Rights Desk",
            },
          }
    );

    const saved = await updateClipJob(updated);
    return NextResponse.json({ job: saved });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to update clip status.",
      },
      { status: 500 }
    );
  }
}
