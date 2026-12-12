import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ClipJobSchema, type ClipJob, type FanChannel } from "@/lib/schema";
import {
  createClipJob,
  isArtistManualReviewRequired,
  updateClipJob,
} from "@/lib/store";
import {
  getSlotById,
  getSlotByStageQr,
  getStageByQr,
} from "@/lib/timetable";
import { runAudioMatch, runFfmpegCommand } from "./audio-match";
import { renderVerticalReel, type AudioMixMode } from "./render-reel";
import { probeVideoFile, runVideoAnalysis } from "./video-analysis";

export interface ProcessClipRequest {
  uploadedFiles?: Array<{ buffer: Buffer; originalName: string }>;
  sampleSlotId?: string;
  contact: string;
  channel: FanChannel;
  ugcConsent: boolean;
  stageQr: string;
  audioMode?: AudioMixMode;
  crowdBedPct?: number;
  audioMastering?: boolean;
  overrideSlotId?: string;
  overrideArtist?: string;
  overrideTrackTitle?: string;
  overridePreviewUrl?: string;
  overrideCoverMedium?: string;
  overrideCoverXl?: string;
  overrideStreamUrl?: string;
}

async function prepareRawInputVideo(params: {
  jobId: string;
  uploadedFiles?: Array<{ buffer: Buffer; originalName: string }>;
  sampleSlotId?: string;
  stageQr: string;
}): Promise<{
  rawVideoPath: string;
  rawVideoUrl: string;
  sourceClipCount: number;
  resolvedSampleSlotId?: string;
}> {
  const { jobId, uploadedFiles, sampleSlotId, stageQr } = params;
  const rawDir = path.join(process.cwd(), "data", "runtime", "raw");
  fs.mkdirSync(rawDir, { recursive: true });

  if (uploadedFiles && uploadedFiles.length > 0) {
    if (uploadedFiles.length > 3) {
      throw new Error("Maximum 3 raw clips per submission.");
    }

    const tempPaths: string[] = [];
    const tempProbes: Array<{ durationSec: number; hasAudio: boolean }> = [];
    try {
      for (let i = 0; i < uploadedFiles.length; i++) {
        const rawExt = path.extname(uploadedFiles[i].originalName || ".mp4");
        const ext = /^\.[a-z0-9]{1,5}$/i.test(rawExt) ? rawExt.toLowerCase() : ".mp4";
        const filePath = path.join(rawDir, `${jobId}_part${i}${ext}`);
        fs.writeFileSync(filePath, uploadedFiles[i].buffer);
        tempPaths.push(filePath);
        const probe = await probeVideoFile(filePath);
        if (probe.durationSec > 32) {
          throw new Error(
            `Clip "${uploadedFiles[i].originalName}" is ${probe.durationSec.toFixed(1)}s — maximum allowed length is 30 seconds.`
          );
        }
        tempProbes.push({ durationSec: probe.durationSec, hasAudio: probe.hasAudio });
      }
    } catch (err) {
      for (const p of tempPaths) {
        fs.rmSync(p, { force: true });
      }
      throw err;
    }

    const finalRawName = `${jobId}.mp4`;
    const finalRawPath = path.join(rawDir, finalRawName);

    if (tempPaths.length === 1) {
      if (path.extname(tempPaths[0]).toLowerCase() === ".mp4") {
        fs.renameSync(tempPaths[0], finalRawPath);
      } else {
        try {
          const transcodeArgs = [
            "-y",
            "-i",
            tempPaths[0],
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-threads",
            "0",
            "-pix_fmt",
            "yuv420p",
          ];
          if (tempProbes[0]?.hasAudio) {
            transcodeArgs.push("-c:a", "aac", "-b:a", "192k");
          } else {
            transcodeArgs.push("-an");
          }
          transcodeArgs.push("-movflags", "+faststart", finalRawPath);
          await runFfmpegCommand(transcodeArgs, 60_000);
        } finally {
          fs.rmSync(tempPaths[0], { force: true });
        }
      }
    } else {
      // Concatenate 2–3 uploaded fan clips (up to 8s each) into a single raw source MP4
      const segDur = Math.min(8, Math.floor(24 / tempPaths.length));
      const args: string[] = ["-y"];
      const filterParts: string[] = [];
      const vLabels: string[] = [];
      const aLabels: string[] = [];

      for (let i = 0; i < tempPaths.length; i++) {
        const probe = tempProbes[i];
        const clippedDur = Number(
          Math.max(0.5, Math.min(segDur, probe.durationSec)).toFixed(2)
        );
        args.push("-t", String(clippedDur), "-i", tempPaths[i]);
        filterParts.push(
          `[${i}:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS[cv${i}]`
        );
        vLabels.push(`[cv${i}]`);
        if (probe.hasAudio) {
          filterParts.push(
            `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[ca${i}]`
          );
        } else {
          filterParts.push(
            `anullsrc=r=48000:cl=stereo,atrim=0:${clippedDur},asetpts=PTS-STARTPTS[ca${i}]`
          );
        }
        aLabels.push(`[ca${i}]`);
      }

      filterParts.push(`${vLabels.join("")}concat=n=${tempPaths.length}:v=1:a=0[vcat]`);
      filterParts.push(`${aLabels.join("")}concat=n=${tempPaths.length}:v=0:a=1[acat]`);

      args.push(
        "-filter_complex",
        filterParts.join(";"),
        "-map",
        "[vcat]",
        "-map",
        "[acat]",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-threads",
        "0",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        finalRawPath
      );
      try {
        await runFfmpegCommand(args, 60_000);
      } finally {
        for (const p of tempPaths) {
          fs.rmSync(p, { force: true });
        }
      }
    }

    return {
      rawVideoPath: finalRawPath,
      rawVideoUrl: `/api/media/raw/${finalRawName}`,
      sourceClipCount: uploadedFiles.length,
    };
  }

  // Sample raw phone concert clip path
  const slot =
    (sampleSlotId ? getSlotById(sampleSlotId) : undefined) ??
    getSlotByStageQr(stageQr);

  const seedRawPath = path.join(
    process.cwd(),
    "public",
    "seed",
    "raw",
    slot.sample_raw_filename
  );
  if (!fs.existsSync(seedRawPath)) {
    throw new Error(
      `Seeded concert video missing (${slot.sample_raw_filename}). Run "npm run seed".`
    );
  }

  const copiedRawName = `${jobId}.mp4`;
  const copiedRawPath = path.join(rawDir, copiedRawName);
  fs.copyFileSync(seedRawPath, copiedRawPath);

  return {
    rawVideoPath: copiedRawPath,
    rawVideoUrl: `/api/media/raw/${copiedRawName}`,
    sourceClipCount: 1,
    resolvedSampleSlotId: slot.id,
  };
}

export async function processClipSubmission(
  req: ProcessClipRequest
): Promise<ClipJob> {
  if (!req.ugcConsent) {
    throw new Error("UGC clearance consent is required to render and unlock your reel.");
  }

  const jobId = `clip_${crypto.randomBytes(4).toString("hex")}`;
  const stage = getStageByQr(req.stageQr);
  const initialSlot =
    (req.sampleSlotId ? getSlotById(req.sampleSlotId) : undefined) ??
    getSlotByStageQr(stage.stage_qr);

  const { rawVideoPath, rawVideoUrl, sourceClipCount, resolvedSampleSlotId } =
    await prepareRawInputVideo({
      jobId,
      uploadedFiles: req.uploadedFiles,
      sampleSlotId: req.sampleSlotId,
      stageQr: stage.stage_qr,
    });

  const now = new Date().toISOString();

  // Create initial ClipJob immediately with status: "processing" and push to War Room
  const processingJob: ClipJob = ClipJobSchema.parse({
    job_id: jobId,
    status: "processing",
    fan: {
      contact: req.contact.trim(),
      channel: req.channel,
      ugc_consent: true,
      stage_qr: stage.stage_qr,
    },
    audio_match: {
      artist: initialSlot.artist,
      track_title: initialSlot.track_title,
      match_method: "deepgram_timetable_fallback",
      confidence: 0,
      sync_offset_sec: initialSlot.default_sync_offset_sec,
      studio_preview_url: `/api/media/previews/${initialSlot.preview_filename}`,
    },
    video_analysis: {
      peak_start_sec: 0,
      peak_end_sec: 12,
      viral_score: 0,
      brand_safe: true,
      detected_sponsors: [],
    },
    outputs: {
      raw_video_url: rawVideoUrl,
      rendered_reel_url: "",
      artist_approval: "pending_review",
      compute_cost_usd: 0.024,
    },
    meta: {
      created_at: now,
      updated_at: now,
      stage_label: stage.name,
      pipeline_stage: "stage_1_2_parallel_ai",
      stream_url: initialSlot.stream_url,
      ticket_url: initialSlot.ticket_url,
      album_cover_xl: initialSlot.album_cover_xl,
      album_cover_medium: initialSlot.album_cover_medium,
      source_clip_count: sourceClipCount,
    },
  });

  await createClipJob(processingJob);

  try {
    const originalFilename = req.uploadedFiles?.[0]?.originalName;

    // Run Stages 1 & 2 in parallel
    const [audioRes, videoRes] = await Promise.all([
      runAudioMatch({
        rawVideoPath,
        stageQr: stage.stage_qr,
        sampleSlotId: resolvedSampleSlotId,
        originalFilename,
        overrideSlotId: req.overrideSlotId,
        overrideArtist: req.overrideArtist,
        overrideTrackTitle: req.overrideTrackTitle,
        overridePreviewUrl: req.overridePreviewUrl,
        overrideCoverMedium: req.overrideCoverMedium,
        overrideCoverXl: req.overrideCoverXl,
        overrideStreamUrl: req.overrideStreamUrl,
      }),
      runVideoAnalysis({
        rawVideoPath,
        stageQr: stage.stage_qr,
        sampleSlotId: resolvedSampleSlotId,
      }),
    ]);

    const isPresetArtist =
      audioRes.artist.toLowerCase() === audioRes.slot.artist.toLowerCase() &&
      audioRes.track_title.toLowerCase() === audioRes.slot.track_title.toLowerCase();

    const effectiveCaptions = isPresetArtist
      ? videoRes.kinetic_captions
      : [
          {
            start_sec: 0.6,
            end_sec: 4.0,
            text: `${audioRes.artist.toUpperCase()} — ${audioRes.track_title.toUpperCase()}`,
            highlight_word: audioRes.track_title.split(/\s+/)[0]?.toUpperCase() || "",
          },
          {
            start_sec: 4.4,
            end_sec: 8.2,
            text: `${stage.short_tag} LIVE AUDIO MASTER`,
            highlight_word: "MASTER",
          },
          {
            start_sec: 8.6,
            end_sec: 11.8,
            text: `ENCORECUT STUDIO ${req.audioMode === "eq_master" ? "EQ RESCUE" : "SYNC"}`,
            highlight_word: req.audioMode === "eq_master" ? "RESCUE" : "SYNC",
          },
        ];

    // Broadcast intermediate progress before Stage 3 FFmpeg render
    const preRenderJob: ClipJob = ClipJobSchema.parse({
      ...processingJob,
      audio_match: {
        artist: audioRes.artist,
        track_title: audioRes.track_title,
        match_method: audioRes.match_method,
        confidence: audioRes.confidence,
        sync_offset_sec: audioRes.sync_offset_sec,
        studio_preview_url: audioRes.studio_preview_url,
      },
      video_analysis: {
        peak_start_sec: videoRes.peak_start_sec,
        peak_end_sec: videoRes.peak_end_sec,
        viral_score: videoRes.viral_score,
        brand_safe: videoRes.brand_safe,
        detected_sponsors: videoRes.detected_sponsors,
      },
      meta: {
        ...processingJob.meta,
        updated_at: new Date().toISOString(),
        pipeline_stage: "stage_3_ffmpeg_compositor",
        crowd_sentiment: videoRes.crowd_sentiment,
        kinetic_captions: effectiveCaptions,
        stream_url: audioRes.stream_url ?? audioRes.slot.stream_url,
        ticket_url: audioRes.slot.ticket_url,
        album_cover_xl:
          audioRes.album_cover_xl ?? audioRes.slot.album_cover_xl,
        album_cover_medium:
          audioRes.album_cover_medium ?? audioRes.slot.album_cover_medium,
        detection_source: audioRes.detection_source,
        adapters: {
          audio: audioRes.adapters.audio,
          video: videoRes.adapter,
          preview: audioRes.adapters.preview,
        },
      },
    });
    await updateClipJob(preRenderJob);

    // Stage 3: Satori Safe-Zone Kinetic PNGs + FFmpeg 9:16 Compositor
    const reelsDir = path.join(process.cwd(), "data", "runtime", "reels");
    fs.mkdirSync(reelsDir, { recursive: true });
    const reelFilename = `${jobId}.mp4`;
    const reelPath = path.join(reelsDir, reelFilename);

    const requestedAudioMode: AudioMixMode =
      req.audioMode === "eq_master" ||
      req.audioMode === "replace" ||
      req.audioMode === "blend"
        ? req.audioMode
        : "replace";
    const requestedCrowdBedPct =
      typeof req.crowdBedPct === "number" && Number.isFinite(req.crowdBedPct)
        ? Math.max(0, Math.min(25, Math.round(req.crowdBedPct)))
        : requestedAudioMode === "blend"
          ? 18
          : 0;
    const requestedMastering = req.audioMastering !== false;

    const rendered = await renderVerticalReel({
      rawVideoPath,
      studioPreviewPath: audioRes.studio_preview_path,
      outputPath: reelPath,
      artist: audioRes.artist,
      trackTitle: audioRes.track_title,
      stageTag: stage.short_tag,
      peakStartSec: videoRes.peak_start_sec,
      peakEndSec: videoRes.peak_end_sec,
      syncOffsetSec: audioRes.sync_offset_sec,
      kineticCaptions: effectiveCaptions,
      allowStockBroll: Boolean(resolvedSampleSlotId),
      isUserUpload: Boolean(req.uploadedFiles && req.uploadedFiles.length > 0),
      audioMode: requestedAudioMode,
      crowdBedPct: requestedCrowdBedPct,
      audioMastering: requestedMastering,
    });

    // Confidence & Rights Gate
    const manualReview = await isArtistManualReviewRequired(audioRes.artist);
    const lowAudioConf = audioRes.confidence < 0.7;
    const lowSponsorConf = videoRes.detected_sponsors.some(
      (s) => s.confidence < 0.7
    );
    const unsafe = !videoRes.brand_safe;

    const reasons: string[] = [];
    if (lowAudioConf) reasons.push(`Audio confidence ${(audioRes.confidence * 100).toFixed(0)}% < 70%`);
    if (lowSponsorConf) reasons.push("Sponsor detection confidence < 70%");
    if (unsafe) reasons.push("Brand safety flag triggered");
    if (manualReview) reasons.push(`${audioRes.artist} Manual Review Mode active`);

    const needsReview = reasons.length > 0;
    const computeCostUsd = Number(
      (
        0.011 +
        (videoRes.adapter === "gemini_live" ? 0.009 : 0.005) +
        (audioRes.adapters.audio === "acrcloud_live" ? 0.004 : 0.003) +
        rendered.durationSec * 0.0004
      ).toFixed(3)
    );

    const finalizedJob: ClipJob = ClipJobSchema.parse({
      ...preRenderJob,
      status: needsReview ? "needs_review" : "completed",
      outputs: {
        raw_video_url: rawVideoUrl,
        rendered_reel_url: `/api/media/reels/${reelFilename}`,
        artist_approval: needsReview ? "pending_review" : "auto_approved",
        compute_cost_usd: computeCostUsd,
      },
      meta: {
        ...preRenderJob.meta,
        updated_at: new Date().toISOString(),
        pipeline_stage: "done",
        review_reason: reasons.length > 0 ? reasons.join(" • ") : undefined,
        duration_sec: rendered.durationSec,
        audio_mode: rendered.audioMode,
        crowd_bed_pct: rendered.crowdBedPct,
        audio_mastering: requestedMastering,
        mastering_chain: rendered.masteringChain,
        track_override_used: audioRes.adapters.audio === "manual_override",
        detection_source: audioRes.detection_source,
      },
    });

    return await updateClipJob(finalizedJob);
  } catch (err) {
    const failedJob: ClipJob = ClipJobSchema.parse({
      ...processingJob,
      status: "failed",
      meta: {
        ...processingJob.meta,
        updated_at: new Date().toISOString(),
        pipeline_stage: "failed",
        error_message: err instanceof Error ? err.message : String(err),
      },
    });
    await updateClipJob(failedJob);
    throw err;
  }
}
