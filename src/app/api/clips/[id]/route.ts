import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { ClipJobSchema } from "@/lib/schema";
import { getClipJob, updateClipJob } from "@/lib/store";
import { getSlotByArtist, getSlotByStageQr, getStageByQr } from "@/lib/timetable";
import { resolveStudioPreview } from "@/lib/pipeline/audio-match";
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
    override_artist?: string;
    override_track_title?: string;
    override_preview_url?: string;
    override_cover_medium?: string;
    override_cover_xl?: string;
    override_stream_url?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  if (body.action === "reprocess") {
    try {
      const rawVideoPath = resolveLocalRawVideoPath(existing.outputs.raw_video_url);
      if (!rawVideoPath) {
        return NextResponse.json(
          { error: "Source raw clip is no longer available on disk." },
          { status: 404 }
        );
      }

      const targetArtist = body.override_artist?.trim() || existing.audio_match.artist;
      const targetTrack =
        body.override_track_title?.trim() || existing.audio_match.track_title;
      const stage = getStageByQr(existing.fan.stage_qr);
      const fallbackSlot =
        getSlotByArtist(targetArtist) ?? getSlotByStageQr(stage.stage_qr);

      const preview = await resolveStudioPreview(
        targetArtist,
        targetTrack,
        fallbackSlot,
        body.override_preview_url,
        {
          albumCoverMedium: body.override_cover_medium,
          albumCoverXl: body.override_cover_xl,
          streamUrl: body.override_stream_url,
        }
      );

      const audioMode: AudioMixMode =
        body.audio_mode === "eq_master" ||
        body.audio_mode === "replace" ||
        body.audio_mode === "blend"
          ? body.audio_mode
          : "replace";
      const crowdBedPct =
        typeof body.crowd_bed_pct === "number" && Number.isFinite(body.crowd_bed_pct)
          ? Math.max(0, Math.min(25, Math.round(body.crowd_bed_pct)))
          : audioMode === "blend"
            ? 15
            : 0;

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
        peakStartSec: existing.video_analysis.peak_start_sec,
        peakEndSec: existing.video_analysis.peak_end_sec,
        syncOffsetSec: existing.audio_match.sync_offset_sec || 2.0,
        kineticCaptions: existing.meta?.kinetic_captions ?? [],
        allowStockBroll: false,
        isUserUpload: true,
        audioMode,
        crowdBedPct,
        audioMastering: true,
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
          studio_preview_url: preview.url,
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
}
