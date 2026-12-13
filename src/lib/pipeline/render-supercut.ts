import crypto from "node:crypto";
import { withRenderSlot } from "./render-limiter";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ClipJob, SupercutRecord } from "@/lib/schema";
import { resolveMediaFilePath } from "@/lib/media-paths";
import { loadStageTimetable } from "@/lib/timetable";
import { runFfmpegCommand } from "./audio-match";
import { renderStageBadgePng } from "./overlay-satori";
import { probeVideoFile } from "./video-analysis";

function resolveJobCropX(job: ClipJob): number {
  const rawName = path.basename(job.outputs.raw_video_url || "");
  if (rawName) {
    try {
      const timetable = loadStageTimetable();
      const slot = timetable.slots.find((s) => s.sample_raw_filename === rawName);
      if (typeof slot?.crop_x_ratio === "number") {
        return Math.max(0.05, Math.min(0.95, slot.crop_x_ratio));
      }
    } catch {
      // Fall back to centered framing
    }
  }
  return 0.5;
}

export async function renderMultiAngleSupercut(
  jobs: ClipJob[]
): Promise<SupercutRecord> {
  return withRenderSlot(() => renderMultiAngleSupercutNow(jobs));
}

async function renderMultiAngleSupercutNow(
  jobs: ClipJob[]
): Promise<SupercutRecord> {
  if (jobs.length < 2 || jobs.length > 5) {
    throw new Error("Supercut requires between 2 and 5 clips of the same song.");
  }

  const primary = jobs[0];
  const supercutId = `supercut_${crypto.randomBytes(4).toString("hex")}`;
  const outFilename = `${supercutId}.mp4`;
  const supercutsDir = path.join(process.cwd(), "data", "runtime", "supercuts");
  fs.mkdirSync(supercutsDir, { recursive: true });
  const outputPath = path.join(supercutsDir, outFilename);

  const studioPath = resolveMediaFilePath(primary.audio_match.studio_preview_url);
  if (!studioPath || !fs.existsSync(studioPath)) {
    throw new Error("Studio master preview audio not found for Supercut.");
  }

  // Dynamic broadcast multi-cam cut rhythm:
  // 2 angles -> A -> B -> A -> B (4 x 3.6s = 14.4s)
  // 3 angles -> A -> B -> C -> A -> B -> C (6 x 2.8s = 16.8s)
  // 4-5 angles -> single pass across all angles (3.4s each)
  const cutPlan: ClipJob[] =
    jobs.length === 2
      ? [jobs[0], jobs[1], jobs[0], jobs[1]]
      : jobs.length === 3
        ? [jobs[0], jobs[1], jobs[2], jobs[0], jobs[1], jobs[2]]
        : [...jobs];
  const segmentDur = jobs.length === 2 ? 3.6 : jobs.length === 3 ? 2.8 : 3.4;

  const primaryTempoRaw = Number(primary.meta?.sync_tempo_ratio ?? 1.0);
  const primaryTempo =
    Number.isFinite(primaryTempoRaw) &&
    primaryTempoRaw >= 0.9 &&
    primaryTempoRaw <= 1.12
      ? primaryTempoRaw
      : 1.0;
  const baseStudioStartSec = Math.max(
    0,
    Math.min(14, Number(primary.audio_match.sync_offset_sec || 0))
  );

  const tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `encorecut-sc-${crypto.randomBytes(3).toString("hex")}-`)
  );

  try {
    const headerPngPath = path.join(tempDir, "supercut-header.png");
    await renderStageBadgePng({
      artist: primary.audio_match.artist,
      trackTitle: primary.audio_match.track_title,
      stageTag: `${jobs.length} FAN ANGLES • LIVE MIX`,
      headerOverride: "OFFICIAL MULTI-ANGLE FAN SUPERCUT",
      outputPath: headerPngPath,
    });

    const probeCache = new Map<string, Awaited<ReturnType<typeof probeVideoFile>>>();
    const args: string[] = ["-y"];
    const clipHasAudio: boolean[] = [];
    const cutCropX: number[] = [];
    const clipSegDurs: number[] = [];

    for (let i = 0; i < cutPlan.length; i++) {
      const job = cutPlan[i];
      const mediaPath =
        resolveMediaFilePath(job.outputs.raw_video_url) ??
        resolveMediaFilePath(job.outputs.rendered_reel_url);

      if (!mediaPath || !fs.existsSync(mediaPath)) {
        throw new Error(`Source video missing for job ${job.job_id}`);
      }

      let probe = probeCache.get(mediaPath);
      if (!probe) {
        probe = await probeVideoFile(mediaPath);
        probeCache.set(mediaPath, probe);
      }
      clipHasAudio.push(probe.hasAudio);
      cutCropX.push(resolveJobCropX(job));

      const safeProbeDur =
        Number.isFinite(probe.durationSec) && probe.durationSec > 0
          ? probe.durationSec
          : 12;
      const actualSegDur = Number(
        Math.min(segmentDur, Math.max(0.5, safeProbeDur)).toFixed(2)
      );
      clipSegDurs.push(actualSegDur);

      // Align every cut chronologically onto the continuous phase-locked song timeline
      const jobTempoRaw = Number(job.meta?.sync_tempo_ratio ?? primaryTempo);
      const jobTempo =
        Number.isFinite(jobTempoRaw) && jobTempoRaw >= 0.9 && jobTempoRaw <= 1.12
          ? jobTempoRaw
          : primaryTempo;
      const jobPeakStart = Math.max(0, Number(job.video_analysis.peak_start_sec || 0));
      const jobSyncOffset = Math.max(0, Number(job.audio_match.sync_offset_sec || 0));
      const jobStudioAtRaw0 = jobSyncOffset - jobPeakStart * jobTempo;
      const timelineStudioSec = baseStudioStartSec + i * actualSegDur * primaryTempo;
      const idealStart = (timelineStudioSec - jobStudioAtRaw0) / jobTempo;

      const maxStart = Math.max(0, safeProbeDur - actualSegDur - 0.15);
      const sliceStart = Number(
        Math.max(0, Math.min(maxStart, idealStart)).toFixed(2)
      );

      args.push("-ss", String(sliceStart), "-t", String(actualSegDur), "-i", mediaPath);
    }

    const actualTotalDur = Number(
      clipSegDurs.reduce((acc, d) => acc + d, 0).toFixed(2)
    );
    const studioIdx = cutPlan.length;
    const headerIdx = cutPlan.length + 1;

    args.push(
      "-stream_loop",
      "-1",
      "-ss",
      String(baseStudioStartSec),
      "-t",
      String(Number((actualTotalDur * primaryTempo + 0.5).toFixed(2))),
      "-i",
      studioPath,
      "-i",
      headerPngPath
    );

    const filterParts: string[] = [];
    const videoLabels: string[] = [];
    const audioLabels: string[] = [];

    for (let i = 0; i < cutPlan.length; i++) {
      const cropX = cutCropX[i].toFixed(3);
      filterParts.push(
        `[${i}:v]scale=1136:2020:force_original_aspect_ratio=increase,crop=1080:1920:x='max(0,min(iw-1080,(iw-1080)*${cropX}+8*sin(t*0.85)))':y='max(0,min(ih-1920,(ih-1920)*0.42+8*cos(t*0.75)))',setsar=1,fps=30,format=yuv420p,eq=contrast=1.08:saturation=1.14:brightness=0.01,unsharp=3:3:0.45:3:3:0.0,setpts=PTS-STARTPTS[sv${i}]`
      );
      videoLabels.push(`[sv${i}]`);

      if (clipHasAudio[i]) {
        filterParts.push(
          `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=120,lowpass=f=7500,asetpts=PTS-STARTPTS[sa${i}]`
        );
      } else {
        filterParts.push(
          `anullsrc=r=48000:cl=stereo,atrim=0:${clipSegDurs[i]},asetpts=PTS-STARTPTS[sa${i}]`
        );
      }
      audioLabels.push(`[sa${i}]`);
    }

    filterParts.push(
      `${videoLabels.join("")}concat=n=${cutPlan.length}:v=1:a=0[vconcat]`
    );
    filterParts.push(
      `${audioLabels.join("")}concat=n=${cutPlan.length}:v=0:a=1,volume=0.12[crowdbed]`
    );
    filterParts.push(
      `[vconcat][${headerIdx}:v]overlay=0:0[vfinal]`
    );
    const tempoFilter =
      Math.abs(primaryTempo - 1) >= 0.004
        ? `,atempo=${primaryTempo.toFixed(4)}`
        : "";
    filterParts.push(
      `[${studioIdx}:a]aresample=48000,aformat=channel_layouts=stereo${tempoFilter},atrim=0:${actualTotalDur},asetpts=PTS-STARTPTS,volume=1.0[studiomaster]`
    );
    filterParts.push(
      "[crowdbed][studiomaster]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,highpass=f=35,acompressor=threshold=-16dB:ratio=2.5:attack=15:release=180:makeup=1.5,loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.95[afinal]"
    );

    args.push(
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "[vfinal]",
      "-map",
      "[afinal]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-threads",
      "0",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      outputPath
    );

    await runFfmpegCommand(args, 120_000);

    return {
      supercut_id: supercutId,
      artist: primary.audio_match.artist,
      track_title: primary.audio_match.track_title,
      source_job_ids: jobs.map((j) => j.job_id),
      rendered_url: `/api/media/supercuts/${outFilename}`,
      duration_sec: actualTotalDur,
      created_at: new Date().toISOString(),
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
