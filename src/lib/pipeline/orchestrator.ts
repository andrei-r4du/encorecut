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
  getSlotByArtist,
  getSlotById,
  getSlotByStageQr,
  getStageByQr,
} from "@/lib/timetable";
import {
  resolveStudioPreview,
  runAudioMatch,
  runFfmpegCommand,
} from "./audio-match";
import {
  alignRawWithStudioPreview,
  type AcousticSyncStatus,
} from "./audio-sync";
import { renderVerticalReel, type AudioMixMode } from "./render-reel";
import { moveUploadedFile } from "@/lib/upload/multipart-to-disk";
import {
  ALLOWED_AUDIO_EXTENSIONS,
  ALLOWED_VIDEO_EXTENSIONS,
  isAllowedFfprobeFormat,
  validateUploadedMediaFile,
} from "@/lib/ffmpeg/security";
import { probeVideoFile, runVideoAnalysis } from "./video-analysis";

/**
 * An uploaded file: either already on disk (streamed there by the upload route — the
 * pipeline moves it, no copy in memory) or an in-memory buffer (tests, small callers).
 */
export type UploadedMedia =
  | {
      tempPath: string;
      size: number;
      originalName: string;
      mimeType?: string;
      buffer?: undefined;
    }
  | {
      buffer: Buffer;
      originalName: string;
      mimeType?: string;
      tempPath?: undefined;
    };

function uploadedSize(file: UploadedMedia): number {
  return file.tempPath !== undefined ? file.size : file.buffer.byteLength;
}

function saveUploadedMedia(file: UploadedMedia, dest: string): void {
  if (file.tempPath !== undefined) moveUploadedFile(file.tempPath, dest);
  else fs.writeFileSync(dest, file.buffer);
}

export class ClipInputError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "ClipInputError";
    this.status = status;
  }
}

export interface ProcessClipRequest {
  uploadedFiles?: UploadedMedia[];
  studioAudioFile?: UploadedMedia;
  sampleSlotId?: string;
  contact: string;
  channel: FanChannel;
  ugcConsent: boolean;
  stageQr: string;
  audioMode?: AudioMixMode;
  crowdBedPct?: number;
  audioMastering?: boolean;
  manualSyncOffsetSec?: number;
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
  uploadedFiles?: UploadedMedia[];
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
      throw new ClipInputError("Maximum 3 raw clips per submission.", 400);
    }

    const tempPaths: string[] = [];
    const tempProbes: Array<{
      durationSec: number;
      hasAudio: boolean;
      formatName: string;
    }> = [];
    try {
      for (let i = 0; i < uploadedFiles.length; i++) {
        const rawExt = path.extname(uploadedFiles[i].originalName || ".mp4").toLowerCase();
        const ext = ALLOWED_VIDEO_EXTENSIONS.has(rawExt) ? rawExt : ".mp4";
        const filePath = path.join(rawDir, `${jobId}_part${i}_${crypto.randomBytes(4).toString("hex")}${ext}`);
        saveUploadedMedia(uploadedFiles[i], filePath);
        tempPaths.push(filePath);

        // Magic-byte + MIME validation BEFORE invoking FFprobe/FFmpeg (blocks .m3u8/concat/HTML payloads)
        const magicCheck = validateUploadedMediaFile(
          filePath,
          "video",
          uploadedFiles[i].mimeType
        );
        if (!magicCheck.ok) {
          if (magicCheck.reason === "audio_only") {
            throw new ClipInputError(
              `Uploaded file "${uploadedFiles[i].originalName}" does not contain a video stream.`,
              400
            );
          }
          throw new ClipInputError(
            `Uploaded file "${uploadedFiles[i].originalName}" is not a valid readable video clip.`,
            400
          );
        }

        let probe: Awaited<ReturnType<typeof probeVideoFile>>;
        try {
          probe = await probeVideoFile(filePath);
        } catch {
          throw new ClipInputError(
            `Uploaded file "${uploadedFiles[i].originalName}" is not a valid readable video clip.`,
            400
          );
        }
        if (!isAllowedFfprobeFormat(probe.formatName, "video")) {
          throw new ClipInputError(
            `Uploaded file "${uploadedFiles[i].originalName}" is not a valid readable video clip.`,
            400
          );
        }
        if (!probe.hasVideo) {
          throw new ClipInputError(
            `Uploaded file "${uploadedFiles[i].originalName}" does not contain a video stream.`,
            400
          );
        }
        if (probe.durationSec > 32) {
          // 32s = 30s limit + 2s ffprobe container-tolerance; say so in the
          // message instead of promising 30s while accepting 30-32s clips.
          throw new ClipInputError(
            `Clip "${uploadedFiles[i].originalName}" is ${probe.durationSec.toFixed(1)}s — maximum allowed length is 30 seconds (up to 32s accepted as ffprobe container tolerance).`,
            400
          );
        }
        tempProbes.push({
          durationSec: probe.durationSec,
          hasAudio: probe.hasAudio,
          formatName: probe.formatName ?? "",
        });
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
      const formatTokens = (tempProbes[0]?.formatName ?? "").toLowerCase().split(",");
      const isNativeMp4 =
        path.extname(tempPaths[0]).toLowerCase() === ".mp4" &&
        formatTokens.includes("mp4");
      if (isNativeMp4) {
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
    throw new ClipInputError(
      "UGC clearance consent is required to render and unlock your reel.",
      400
    );
  }

  const jobId = `clip_${crypto.randomBytes(8).toString("hex")}`;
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
    const isUserUpload = Boolean(req.uploadedFiles && req.uploadedFiles.length > 0);

    // Optional full-length studio MP3/WAV attached by the user or label FOH desk
    let customStudioPath: string | null = null;
    let customStudioUrl: string | null = null;
    if (req.studioAudioFile && uploadedSize(req.studioAudioFile) > 1000) {
      const previewsDir = path.join(process.cwd(), "data", "runtime", "previews");
      fs.mkdirSync(previewsDir, { recursive: true });
      const rawExt = path.extname(req.studioAudioFile.originalName || ".mp3").toLowerCase();
      const safeExt = ALLOWED_AUDIO_EXTENSIONS.has(rawExt) ? rawExt : ".mp3";
      const customName = `studio_${jobId}${safeExt}`;
      const candidatePath = path.join(previewsDir, customName);
      saveUploadedMedia(req.studioAudioFile, candidatePath);
      try {
        const audioMagic = validateUploadedMediaFile(
          candidatePath,
          "audio",
          req.studioAudioFile.mimeType
        );
        if (!audioMagic.ok) {
          throw new ClipInputError(
            `Uploaded studio audio "${req.studioAudioFile.originalName}" is not a valid audio file.`,
            400
          );
        }
        const audioProbe = await probeVideoFile(candidatePath);
        if (!isAllowedFfprobeFormat(audioProbe.formatName, "audio") || !audioProbe.hasAudio) {
          throw new ClipInputError(
            `Uploaded studio audio "${req.studioAudioFile.originalName}" does not contain a readable audio stream.`,
            400
          );
        }
        if (audioProbe.durationSec > 900) {
          throw new ClipInputError(
            "Studio audio exceeds the 15-minute maximum duration limit.",
            400
          );
        }
        customStudioPath = candidatePath;
        customStudioUrl = `/api/media/previews/${customName}`;
      } catch (err) {
        fs.rmSync(candidatePath, { force: true });
        throw err;
      }
    }

    // Run Stages 1 & 2 in parallel
    let [audioRes, videoRes] = await Promise.all([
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
        isUserUpload,
      }),
    ]);

    // Zero-ACRCloud Multimodal Song ID: if untagged upload fell back to timetable,
    // use Gemini's recognized artist + song title and fetch its real Deezer 30s studio preview.
    if (
      !resolvedSampleSlotId &&
      audioRes.adapters.audio === "timetable_fallback" &&
      videoRes.adapter === "gemini_live" &&
      videoRes.detected_artist &&
      videoRes.detected_track_title
    ) {
      const matchedSlot =
        getSlotByArtist(videoRes.detected_artist) ?? audioRes.slot;
      const preview = await resolveStudioPreview(
        videoRes.detected_artist,
        videoRes.detected_track_title,
        matchedSlot
      );
      audioRes = {
        ...audioRes,
        artist: preview.resolvedArtist || videoRes.detected_artist,
        track_title: preview.resolvedTrackTitle || videoRes.detected_track_title,
        confidence: 0.9,
        studio_preview_url: preview.url,
        studio_preview_path: preview.filePath,
        album_cover_xl: preview.albumCoverXl ?? audioRes.album_cover_xl,
        album_cover_medium:
          preview.albumCoverMedium ?? audioRes.album_cover_medium,
        stream_url: preview.streamUrl ?? audioRes.stream_url,
        detection_source: "gemini_multimodal_deezer",
        slot: matchedSlot,
        adapters: {
          audio: "metadata_deezer_match",
          preview: preview.adapter,
        },
      };
    }

    if (customStudioPath && customStudioUrl) {
      audioRes = {
        ...audioRes,
        studio_preview_path: customStudioPath,
        studio_preview_url: customStudioUrl,
        detection_source: `${audioRes.detection_source}+custom_studio_master`,
      };
    }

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

    // Stage 2.5: Real Acoustic Chromagram + Onset Flux Phase-Lock Engine
    let effectiveAudioMode: AudioMixMode = requestedAudioMode;
    let effectiveCrowdBedPct = requestedCrowdBedPct;
    let finalPeakStartSec = videoRes.peak_start_sec;
    let finalPeakEndSec = videoRes.peak_end_sec;
    let finalSyncOffsetSec = audioRes.sync_offset_sec;
    let syncStatus: AcousticSyncStatus = "eq_original";
    let syncConfidence = 1.0;
    let syncNote =
      "Original live concert audio preserved in exact 1:1 lip-sync with 5-band Rescue EQ & -14 LUFS mastering.";
    let syncTempoRatio = 1.0;
    let allowShortOverlap = false;

    if (requestedAudioMode !== "eq_master") {
      if (
        typeof req.manualSyncOffsetSec === "number" &&
        Number.isFinite(req.manualSyncOffsetSec) &&
        req.manualSyncOffsetSec >= 0
      ) {
        finalSyncOffsetSec = Number(req.manualSyncOffsetSec.toFixed(2));
        syncStatus = "manual_offset";
        syncConfidence = 0.9;
        syncNote = `Manual studio sync offset applied at +${finalSyncOffsetSec.toFixed(2)}s.`;
      } else {
        try {
          const syncRes = await alignRawWithStudioPreview({
            rawVideoPath,
            studioPreviewPath: audioRes.studio_preview_path,
            desiredPeakStartSec: videoRes.peak_start_sec,
            desiredPeakEndSec: videoRes.peak_end_sec,
          });
          syncConfidence = syncRes.confidence;
          syncNote = syncRes.note;
          syncTempoRatio = syncRes.tempoRatio;

          if (syncRes.matched) {
            syncStatus = "locked";
            finalPeakStartSec = syncRes.recommendedPeakStartSec;
            finalPeakEndSec = syncRes.recommendedPeakEndSec;
            finalSyncOffsetSec = syncRes.syncOffsetSec;
            allowShortOverlap = true;
          } else {
            // Smart Sync Guard: never overwrite a live performance with mismatched audio from another section!
            syncStatus = "outside_preview_window";
            effectiveAudioMode = "eq_master";
            effectiveCrowdBedPct = 100;
            finalSyncOffsetSec = 0;
          }
        } catch {
          // If PCM extraction fails on an unusual codec, keep original audio safely in sync
          syncStatus = "outside_preview_window";
          syncConfidence = 0.25;
          syncNote =
            "Acoustic alignment could not decode audio stream — protected lip-sync with Live EQ Rescue.";
          effectiveAudioMode = "eq_master";
          effectiveCrowdBedPct = 100;
          finalSyncOffsetSec = 0;
        }
      }
    } else {
      finalSyncOffsetSec = 0;
    }

    const isPresetArtist =
      audioRes.artist.toLowerCase() === audioRes.slot.artist.toLowerCase() &&
      audioRes.track_title.toLowerCase() === audioRes.slot.track_title.toLowerCase();

    const hasLiveGeminiCaptions =
      videoRes.adapter === "gemini_live" && videoRes.kinetic_captions.length >= 2;

    const rawEffectiveCaptions =
      isPresetArtist || hasLiveGeminiCaptions
        ? videoRes.kinetic_captions
        : [
            {
              start_sec: 0.6,
              end_sec: 4.0,
              text: `${audioRes.artist.toUpperCase()} — ${audioRes.track_title.toUpperCase()}`,
              highlight_word:
                audioRes.track_title.split(/\s+/)[0]?.toUpperCase() || "",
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
              text: `ENCORECUT STUDIO ${effectiveAudioMode === "eq_master" ? "EQ RESCUE" : "SYNC"}`,
              highlight_word:
                effectiveAudioMode === "eq_master" ? "RESCUE" : "SYNC",
            },
          ];

    // If acoustic sync shifted peak_start_sec to stay inside the studio overlap window,
    // shift relative lyric timestamps by the same delta so captions remain frame-accurate.
    const peakDelta = finalPeakStartSec - videoRes.peak_start_sec;
    const effectiveClipSpan = Math.max(4, finalPeakEndSec - finalPeakStartSec);
    const effectiveCaptions =
      Math.abs(peakDelta) >= 0.25
        ? rawEffectiveCaptions
            .map((cap) => {
              const shiftedStart = Number(
                Math.max(0.2, cap.start_sec - peakDelta).toFixed(2)
              );
              const shiftedEnd = Number(
                Math.min(
                  effectiveClipSpan - 0.15,
                  Math.max(shiftedStart + 1.0, cap.end_sec - peakDelta)
                ).toFixed(2)
              );
              return { ...cap, start_sec: shiftedStart, end_sec: shiftedEnd };
            })
            .filter((cap) => cap.start_sec < effectiveClipSpan - 0.5)
        : rawEffectiveCaptions;

    // Broadcast intermediate progress before Stage 3 FFmpeg render
    const preRenderJob: ClipJob = ClipJobSchema.parse({
      ...processingJob,
      audio_match: {
        artist: audioRes.artist,
        track_title: audioRes.track_title,
        match_method: audioRes.match_method,
        confidence: audioRes.confidence,
        sync_offset_sec: finalSyncOffsetSec,
        studio_preview_url: audioRes.studio_preview_url,
      },
      video_analysis: {
        peak_start_sec: finalPeakStartSec,
        peak_end_sec: finalPeakEndSec,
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
        sync_status: syncStatus,
        sync_confidence: syncConfidence,
        sync_note: syncNote,
        sync_tempo_ratio: syncTempoRatio,
        custom_studio_audio: Boolean(customStudioPath),
        detection_source: audioRes.detection_source,
        sponsor_source: videoRes.sponsor_source,
        sponsor_appearances: videoRes.sponsor_appearances,
        adapters: {
          audio: audioRes.adapters.audio,
          video: videoRes.adapter,
          preview: customStudioPath ? "custom_studio_upload" : audioRes.adapters.preview,
        },
      },
    });
    await updateClipJob(preRenderJob);

    // Stage 3: Satori Safe-Zone Kinetic PNGs + FFmpeg 9:16 Compositor
    const reelsDir = path.join(process.cwd(), "data", "runtime", "reels");
    fs.mkdirSync(reelsDir, { recursive: true });
    const reelFilename = `${jobId}.mp4`;
    const reelPath = path.join(reelsDir, reelFilename);

    const rendered = await renderVerticalReel({
      rawVideoPath,
      studioPreviewPath: audioRes.studio_preview_path,
      outputPath: reelPath,
      artist: audioRes.artist,
      trackTitle: audioRes.track_title,
      stageTag: stage.short_tag,
      peakStartSec: finalPeakStartSec,
      peakEndSec: finalPeakEndSec,
      syncOffsetSec: finalSyncOffsetSec,
      kineticCaptions: effectiveCaptions,
      allowStockBroll: false,
      isUserUpload: true,
      audioMode: effectiveAudioMode,
      crowdBedPct: effectiveCrowdBedPct,
      audioMastering: requestedMastering,
      allowShortOverlap,
      studioTempoRatio: syncTempoRatio,
      cropXRatio: resolvedSampleSlotId ? audioRes.slot.crop_x_ratio : 0.5,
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
        raw_mean_db: rendered.rawMeanDb,
        raw_peak_db: rendered.rawPeakDb,
        mastered_mean_db: rendered.masteredMeanDb,
        mastered_peak_db: rendered.masteredPeakDb,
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
