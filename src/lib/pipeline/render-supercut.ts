import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ClipJob, SupercutRecord } from "@/lib/schema";
import { resolveMediaFilePath } from "@/lib/media-paths";
import { runFfmpegCommand } from "./audio-match";
import { renderStageBadgePng } from "./overlay-satori";
import { probeVideoFile } from "./video-analysis";

export async function renderMultiAngleSupercut(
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

  const segmentDur = jobs.length <= 3 ? 3.8 : 3.2;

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

    const args: string[] = ["-y"];
    const clipHasAudio: boolean[] = [];
    const clipSegDurs: number[] = [];

    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      const mediaPath =
        resolveMediaFilePath(job.outputs.raw_video_url) ??
        resolveMediaFilePath(job.outputs.rendered_reel_url);

      if (!mediaPath || !fs.existsSync(mediaPath)) {
        throw new Error(`Source video missing for job ${job.job_id}`);
      }

      const probe = await probeVideoFile(mediaPath);
      clipHasAudio.push(probe.hasAudio);

      const actualSegDur = Number(
        Math.min(segmentDur, Math.max(0.5, probe.durationSec)).toFixed(2)
      );
      clipSegDurs.push(actualSegDur);

      // Chronological staggered slice offset across angles
      const maxStart = Math.max(0, probe.durationSec - actualSegDur - 0.2);
      const sliceStart = Number(
        Math.min(maxStart, (i * 1.4) % Math.max(1, maxStart || 1)).toFixed(2)
      );

      args.push("-ss", String(sliceStart), "-t", String(actualSegDur), "-i", mediaPath);
    }

    const actualTotalDur = Number(
      clipSegDurs.reduce((acc, d) => acc + d, 0).toFixed(2)
    );
    const studioIdx = jobs.length;
    const headerIdx = jobs.length + 1;

    args.push(
      "-stream_loop",
      "-1",
      "-ss",
      String(Math.max(0, Math.min(14, primary.audio_match.sync_offset_sec))),
      "-t",
      String(actualTotalDur),
      "-i",
      studioPath,
      "-i",
      headerPngPath
    );

    const filterParts: string[] = [];
    const videoLabels: string[] = [];
    const audioLabels: string[] = [];

    for (let i = 0; i < jobs.length; i++) {
      filterParts.push(
        `[${i}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS[sv${i}]`
      );
      videoLabels.push(`[sv${i}]`);

      if (clipHasAudio[i]) {
        filterParts.push(
          `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[sa${i}]`
        );
      } else {
        filterParts.push(
          `anullsrc=r=48000:cl=stereo,atrim=0:${clipSegDurs[i]},asetpts=PTS-STARTPTS[sa${i}]`
        );
      }
      audioLabels.push(`[sa${i}]`);
    }

    filterParts.push(
      `${videoLabels.join("")}concat=n=${jobs.length}:v=1:a=0[vconcat]`
    );
    filterParts.push(
      `${audioLabels.join("")}concat=n=${jobs.length}:v=0:a=1,volume=0.15[crowdbed]`
    );
    filterParts.push(
      `[vconcat][${headerIdx}:v]overlay=0:0[vfinal]`
    );
    filterParts.push(
      `[${studioIdx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.0[studiomaster]`
    );
    filterParts.push(
      "[crowdbed][studiomaster]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[afinal]"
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
