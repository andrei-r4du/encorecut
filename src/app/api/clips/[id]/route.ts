import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { ClipJobSchema, type ClipJob } from "@/lib/schema";
import { getClipJob, updateClipJob } from "@/lib/store";
import { getSlotByArtist, getSlotByStageQr, getStageByQr } from "@/lib/timetable";
import { resolveBucketFilePath, resolveMediaFilePath } from "@/lib/media-paths";
import { isSafeHttpOrRelativeUrl } from "@/lib/ffmpeg/security";
import {
  authorizeWarRoomMutation,
  isWarRoomOperator,
} from "@/lib/social/auth";
import {
  checkSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { SocialError } from "@/lib/social/store";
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

const SAFE_CLIP_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeText(value: string, maxLen = 200): string {
  return value
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .trim()
    .slice(0, maxLen);
}

function resolveLocalRawVideoPath(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  // Prefer canonical /api/media/<bucket>/<filename> resolution (enforces realpath containment)
  const viaMediaUrl = resolveMediaFilePath(rawUrl);
  if (viaMediaUrl) return viaMediaUrl;

  const clean = rawUrl.split("?")[0] || "";
  const filename = path.basename(clean);
  if (!filename) return null;
  return resolveBucketFilePath("raw", filename);
}

function redactJobForPublic(job: ClipJob): ClipJob {
  if (!job.fan.contact) return job;
  return {
    ...job,
    fan: {
      ...job.fan,
      contact: "[redacted]",
    },
  };
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!SAFE_CLIP_ID_RE.test(id)) {
    return jsonNoStore({ error: "ClipJob not found" }, 404);
  }
  const job = await getClipJob(id);
  if (!job) {
    return jsonNoStore({ error: "ClipJob not found" }, 404);
  }
  const payloadJob = isWarRoomOperator(req) ? job : redactJobForPublic(job);
  return jsonNoStore({ job: payloadJob });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const originCheck = checkSameOrigin(req);
  if (!originCheck.ok) {
    return jsonNoStore({ error: originCheck.error }, originCheck.status);
  }

  const authCheck = authorizeWarRoomMutation(req);
  if (!authCheck.ok) {
    return jsonNoStore({ error: authCheck.error }, authCheck.status);
  }

  const { id } = await context.params;
  if (!SAFE_CLIP_ID_RE.test(id)) {
    return jsonNoStore({ error: "ClipJob not found" }, 404);
  }

  const existing = await getClipJob(id);
  if (!existing) {
    return jsonNoStore({ error: "ClipJob not found" }, 404);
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
    body = (await readSafeJsonObject(req, 64 * 1024)) as typeof body;
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Invalid JSON request body." }, 400);
  }

  if (body.action === "reprocess") {
    const overrideFields = [
      ["override_artist", 120],
      ["override_track_title", 160],
      ["override_preview_url", 1024],
      ["override_cover_medium", 1024],
      ["override_cover_xl", 1024],
      ["override_stream_url", 1024],
    ] as const;
    const rawObj = body as Record<string, unknown>;
    const cleanOverrides: Partial<Record<(typeof overrideFields)[number][0], string>> = {};
    for (const [field, maxLen] of overrideFields) {
      const val = rawObj[field];
      if (val !== undefined && val !== null) {
        if (typeof val !== "string") {
          return jsonNoStore(
            { error: `Field "${field}" must be a string.` },
            400
          );
        }
        const trimmed = sanitizeText(val, maxLen);
        if (trimmed) cleanOverrides[field] = trimmed;
      }
    }

    for (const urlField of [
      "override_cover_medium",
      "override_cover_xl",
      "override_stream_url",
    ] as const) {
      const val = cleanOverrides[urlField];
      if (val && !isSafeHttpOrRelativeUrl(val)) {
        return jsonNoStore(
          { error: `Invalid URL scheme for "${urlField}".` },
          400
        );
      }
    }

    try {
      const rawVideoPath = resolveLocalRawVideoPath(existing.outputs.raw_video_url);
      if (!rawVideoPath) {
        return jsonNoStore(
          { error: "Source raw clip is no longer available on disk." },
          404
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
          body.sync_offset_sec >= 0 &&
          body.sync_offset_sec <= 3600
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

      const reelsDir = path.resolve(process.cwd(), "data", "runtime", "reels");
      fs.mkdirSync(reelsDir, { recursive: true });
      const safeJobSlug = existing.job_id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "clip";
      const newFilename = `${safeJobSlug}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}.mp4`;
      const reelPath = path.resolve(reelsDir, newFilename);
      if (path.dirname(reelPath) !== reelsDir) {
        return jsonNoStore({ error: "Invalid output destination." }, 400);
      }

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
      return jsonNoStore({ job: saved });
    } catch {
      return jsonNoStore({ error: "Failed to re-master clip." }, 500);
    }
  }

  if (body.action !== "approve" && body.action !== "reject") {
    return jsonNoStore(
      { error: 'Action must be "approve", "reject", or "reprocess".' },
      400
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
    return jsonNoStore({ job: saved });
  } catch {
    return jsonNoStore({ error: "Failed to update clip status." }, 500);
  }
}
