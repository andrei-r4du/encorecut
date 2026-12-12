import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { resolveFfmpegBinaries } from "@/lib/ffmpeg/binaries";
import {
  resolveStudioPreview,
  runAudioMatch,
} from "@/lib/pipeline/audio-match";
import { generateAnimatedConcertScene } from "@/lib/pipeline/concert-motion-scene";
import {
  buildAudioFilterGraph,
  renderVerticalReel,
} from "@/lib/pipeline/render-reel";
import {
  probeVideoFile,
  runVideoAnalysis,
} from "@/lib/pipeline/video-analysis";
import { getSlotByStageQr } from "@/lib/timetable";
import { listClipJobs } from "@/lib/store";
import { POST as postClips } from "@/app/api/clips/route";
import { PATCH as patchClip } from "@/app/api/clips/[id]/route";
import { GET as getMedia } from "@/app/api/media/[bucket]/[filename]/route";

function probeFull(filePath: string): {
  width: number;
  height: number;
  pixFmt: string;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  durationSec: number;
} {
  const { ffprobe } = resolveFfmpegBinaries();
  const out = execFileSync(
    ffprobe,
    [
      "-v",
      "quiet",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      filePath,
    ],
    { encoding: "utf-8", windowsHide: true }
  );
  const parsed = JSON.parse(out) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      pix_fmt?: string;
      width?: number;
      height?: number;
    }>;
  };
  const v = parsed.streams?.find((s) => s.codec_type === "video");
  const a = parsed.streams?.find((s) => s.codec_type === "audio");
  return {
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    pixFmt: v?.pix_fmt ?? "",
    videoCodec: v?.codec_name ?? "",
    audioCodec: a?.codec_name ?? null,
    hasAudio: Boolean(a),
    durationSec: Number(parsed.format?.duration ?? 0),
  };
}

describe("Chaos media pipeline edge cases (silent, short, odd-res, concurrency, range)", () => {
  const { ffmpeg } = resolveFfmpegBinaries();
  const studioPreview = path.join(
    process.cwd(),
    "public",
    "seed",
    "previews",
    "the-motans.mp3"
  );

  it("renders silent (-an) video safely in eq_master, replace+crowd-bed, and missing-preview anullsrc fallback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-silent-"));
    try {
      const silentPath = path.join(tmpDir, "silent-no-audio.mp4");
      execFileSync(
        ffmpeg,
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=720x1280:rate=24:duration=4",
          "-an",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          silentPath,
        ],
        { stdio: "ignore", windowsHide: true }
      );

      const inProbe = await probeVideoFile(silentPath);
      expect(inProbe.hasAudio).toBe(false);

      // Verify buildAudioFilterGraph never references [0:a] when hasRawAudio=false
      const eqNoAudio = buildAudioFilterGraph({
        hasRawAudio: false,
        hasStudioAudio: true,
        audioMode: "eq_master",
      });
      expect(eqNoAudio.filters.join(";")).not.toContain("[0:a]");
      expect(eqNoAudio.filters.join(";")).toContain("[1:a]");

      const replaceNoAudio = buildAudioFilterGraph({
        hasRawAudio: false,
        hasStudioAudio: true,
        audioMode: "replace",
        crowdBedPct: 20,
      });
      expect(replaceNoAudio.filters.join(";")).not.toContain("[0:a]");
      expect(replaceNoAudio.resolvedCrowdBedPct).toBe(0);

      const anullGraph = buildAudioFilterGraph({
        hasRawAudio: false,
        hasStudioAudio: false,
        durationSec: 4,
        audioMode: "eq_master",
      });
      expect(anullGraph.filters.join(";")).toContain("anullsrc=");
      expect(anullGraph.masteringChain).toBe("anullsrc_silence_fallback");

      // Render real MP4s for eq_master, replace+crowdBedPct, and missing-studio anullsrc fallback
      const outEq = path.join(tmpDir, "out-eq.mp4");
      const outReplace = path.join(tmpDir, "out-replace.mp4");
      const outAnull = path.join(tmpDir, "out-anull.mp4");

      await Promise.all([
        renderVerticalReel({
          rawVideoPath: silentPath,
          studioPreviewPath: studioPreview,
          outputPath: outEq,
          artist: "The Motans",
          trackTitle: "Weekend",
          stageTag: "MAIN STAGE",
          peakStartSec: 0,
          peakEndSec: 4,
          syncOffsetSec: 2,
          audioMode: "eq_master",
          kineticCaptions: [],
          isUserUpload: true,
        }),
        renderVerticalReel({
          rawVideoPath: silentPath,
          studioPreviewPath: studioPreview,
          outputPath: outReplace,
          artist: "The Motans",
          trackTitle: "Weekend",
          stageTag: "MAIN STAGE",
          peakStartSec: 0,
          peakEndSec: 4,
          syncOffsetSec: 2,
          audioMode: "replace",
          crowdBedPct: 18,
          kineticCaptions: [],
          isUserUpload: true,
        }),
        renderVerticalReel({
          rawVideoPath: silentPath,
          studioPreviewPath: path.join(tmpDir, "missing-preview.mp3"),
          outputPath: outAnull,
          artist: "The Motans",
          trackTitle: "Weekend",
          stageTag: "MAIN STAGE",
          peakStartSec: 0,
          peakEndSec: 4,
          syncOffsetSec: 2,
          audioMode: "eq_master",
          kineticCaptions: [],
          isUserUpload: true,
        }),
      ]);

      for (const outPath of [outEq, outReplace, outAnull]) {
        const p = probeFull(outPath);
        expect(p.width).toBe(1080);
        expect(p.height).toBe(1920);
        expect(p.pixFmt).toBe("yuv420p");
        expect(p.videoCodec).toBe("h264");
        expect(p.hasAudio).toBe(true);
        expect(p.audioCodec).toBe("aac");
        expect(p.durationSec).toBeGreaterThanOrEqual(3.5);
      }

      // Also verify video analysis & audio match don't crash on silent (-an) clips offline
      const prevOffline = process.env.ENCORECUT_OFFLINE;
      const prevGemini = process.env.GEMINI_API_KEY;
      process.env.ENCORECUT_OFFLINE = "1";
      delete process.env.GEMINI_API_KEY;
      try {
        const va = await runVideoAnalysis({
          rawVideoPath: silentPath,
          stageQr: "main_stage",
        });
        expect(va.peak_start_sec).toBe(0);
        expect(va.peak_end_sec).toBeGreaterThanOrEqual(3.5);

        const am = await runAudioMatch({
          rawVideoPath: silentPath,
          stageQr: "main_stage",
          originalFilename: "IMG_0001.mp4",
        });
        expect(am.confidence).toBeLessThan(0.7);
        expect(fs.existsSync(am.studio_preview_path)).toBe(true);
      } finally {
        if (prevOffline === undefined) delete process.env.ENCORECUT_OFFLINE;
        else process.env.ENCORECUT_OFFLINE = prevOffline;
        if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("renders short (2.2s) 640x480 60fps and true odd-resolution (853x481) clips into clean 1080x1920 yuv420p h264/aac", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-odd-short-"));
    try {
      const short4x3Path = path.join(tmpDir, "short-640x480-60fps.mp4");
      execFileSync(
        ffmpeg,
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=640x480:rate=60:duration=2.2",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:duration=2.2",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-shortest",
          short4x3Path,
        ],
        { stdio: "ignore", windowsHide: true }
      );

      // True odd dimensions 853x481 via rgbtestsrc + libx264rgb (gbrp)
      const oddResPath = path.join(tmpDir, "odd-853x481.mp4");
      execFileSync(
        ffmpeg,
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "rgbtestsrc=s=853x481:r=30:d=2.6",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=520:duration=2.6",
          "-c:v",
          "libx264rgb",
          "-preset",
          "ultrafast",
          "-c:a",
          "aac",
          "-shortest",
          oddResPath,
        ],
        { stdio: "ignore", windowsHide: true }
      );

      const oddProbe = probeFull(oddResPath);
      expect(oddProbe.width).toBe(853);
      expect(oddProbe.height).toBe(481);

      const outShort = path.join(tmpDir, "out-short.mp4");
      const outOdd = path.join(tmpDir, "out-odd.mp4");

      // Include captions that approach/exceed short clip duration to verify between(t,start,end) clamping
      const trickyCaptions = [
        { start_sec: 0.3, end_sec: 5.0, text: "SHORT CLIP DROP", highlight_word: "DROP" },
        { start_sec: 2.05, end_sec: 4.5, text: "TOO LATE CAPTION", highlight_word: "LATE" },
      ];

      await Promise.all([
        renderVerticalReel({
          rawVideoPath: short4x3Path,
          studioPreviewPath: studioPreview,
          outputPath: outShort,
          artist: "INNA",
          trackTitle: "Hot",
          stageTag: "ARENA",
          peakStartSec: 0.8,
          peakEndSec: 12,
          syncOffsetSec: 3.0,
          audioMode: "replace",
          kineticCaptions: trickyCaptions,
          isUserUpload: true,
        }),
        renderVerticalReel({
          rawVideoPath: oddResPath,
          studioPreviewPath: studioPreview,
          outputPath: outOdd,
          artist: "Swae Lee",
          trackTitle: "Sunflower",
          stageTag: "SUNSET",
          peakStartSec: 0,
          peakEndSec: 2.6,
          syncOffsetSec: 1.5,
          audioMode: "eq_master",
          kineticCaptions: trickyCaptions,
          isUserUpload: true,
        }),
      ]);

      const pShort = probeFull(outShort);
      expect(pShort.width).toBe(1080);
      expect(pShort.height).toBe(1920);
      expect(pShort.pixFmt).toBe("yuv420p");
      expect(pShort.videoCodec).toBe("h264");
      expect(pShort.audioCodec).toBe("aac");
      expect(pShort.durationSec).toBeGreaterThanOrEqual(1.8);
      expect(pShort.durationSec).toBeLessThanOrEqual(2.8);

      const pOdd = probeFull(outOdd);
      expect(pOdd.width).toBe(1080);
      expect(pOdd.height).toBe(1920);
      expect(pOdd.pixFmt).toBe("yuv420p");
      expect(pOdd.videoCodec).toBe("h264");
      expect(pOdd.audioCodec).toBe("aac");
      expect(pOdd.durationSec).toBeGreaterThanOrEqual(2.2);
      expect(pOdd.durationSec).toBeLessThanOrEqual(3.2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("coalesces concurrent scene-cache renders atomically and reuses cached MP4 cleanly", async () => {
    const uniqueTrack = `ChaosCacheTest-${Date.now()}`;
    let cachedPath: string | null = null;
    try {
      const [p1, p2] = await Promise.all([
        generateAnimatedConcertScene({
          artist: "The Motans",
          trackTitle: uniqueTrack,
          stageTag: "MAIN STAGE",
          durationSec: 8,
        }),
        generateAnimatedConcertScene({
          artist: "The Motans",
          trackTitle: uniqueTrack,
          stageTag: "MAIN STAGE",
          durationSec: 8,
        }),
      ]);

      cachedPath = p1;
      expect(p1).toBe(p2);
      expect(fs.existsSync(p1)).toBe(true);
      expect(fs.statSync(p1).size).toBeGreaterThan(100_000);

      // 3rd call must be an instant cache hit
      const t0 = Date.now();
      const p3 = await generateAnimatedConcertScene({
        artist: "The Motans",
        trackTitle: uniqueTrack,
        stageTag: "MAIN STAGE",
        durationSec: 8,
      });
      const elapsedMs = Date.now() - t0;
      expect(p3).toBe(p1);
      expect(elapsedMs).toBeLessThan(250);

      const probed = probeFull(p1);
      expect(probed.width).toBe(1080);
      expect(probed.height).toBe(1920);
      expect(probed.videoCodec).toBe("h264");
      expect(probed.pixFmt).toBe("yuv420p");
    } finally {
      if (cachedPath && fs.existsSync(cachedPath)) {
        fs.rmSync(cachedPath, { force: true });
      }
    }
  }, 60_000);

  it("recovers from missing seed preview filename offline and enforces HTTP 206/416/404/400 range & traversal guards", async () => {
    const prevOffline = process.env.ENCORECUT_OFFLINE;
    process.env.ENCORECUT_OFFLINE = "1";
    try {
      const baseSlot = getSlotByStageQr("main_stage");
      const brokenSlot = {
        ...baseSlot,
        preview_filename: "definitely-missing-preview-xyz.mp3",
      };
      const resolved = await resolveStudioPreview(
        "Offline Unknown Artist",
        "Offline Missing Track",
        brokenSlot
      );
      expect(resolved.adapter).toBe("seed_preview_fallback");
      expect(fs.existsSync(resolved.filePath)).toBe(true);
      expect(fs.statSync(resolved.filePath).size).toBeGreaterThan(10_000);
    } finally {
      if (prevOffline === undefined) delete process.env.ENCORECUT_OFFLINE;
      else process.env.ENCORECUT_OFFLINE = prevOffline;
    }

    const reelPath = path.join(
      process.cwd(),
      "data",
      "runtime",
      "reels",
      "clip_show_01_coldplay-viva-la-vida.mp4"
    );
    const totalSize = fs.statSync(reelPath).size;

    // Suffix byte range bytes=-256
    const suffixRes = await getMedia(
      new NextRequest("http://127.0.0.1:3000/api/media/reels/clip_show_01_coldplay-viva-la-vida.mp4", {
        headers: { range: "bytes=-256" },
      }),
      { params: Promise.resolve({ bucket: "reels", filename: "clip_show_01_coldplay-viva-la-vida.mp4" }) }
    );
    expect(suffixRes.status).toBe(206);
    expect(suffixRes.headers.get("content-range")).toBe(
      `bytes ${totalSize - 256}-${totalSize - 1}/${totalSize}`
    );
    expect((await suffixRes.arrayBuffer()).byteLength).toBe(256);

    // Case-insensitive BYTES=0-511
    const upperRes = await getMedia(
      new NextRequest("http://127.0.0.1:3000/api/media/reels/clip_show_01_coldplay-viva-la-vida.mp4", {
        headers: { range: "BYTES=0-511" },
      }),
      { params: Promise.resolve({ bucket: "reels", filename: "clip_show_01_coldplay-viva-la-vida.mp4" }) }
    );
    expect(upperRes.status).toBe(206);
    expect((await upperRes.arrayBuffer()).byteLength).toBe(512);

    // Unsatisfiable / malformed ranges -> 416
    for (const badRange of [
      `bytes=${totalSize + 100}-`,
      "bytes=500-100",
      "bytes=-0",
      "items=0-100",
    ]) {
      const r416 = await getMedia(
        new NextRequest("http://127.0.0.1:3000/api/media/reels/clip_show_01_coldplay-viva-la-vida.mp4", {
          headers: { range: badRange },
        }),
        { params: Promise.resolve({ bucket: "reels", filename: "clip_show_01_coldplay-viva-la-vida.mp4" }) }
      );
      expect(r416.status).toBe(416);
      expect(r416.headers.get("content-range")).toBe(`bytes */${totalSize}`);
    }

    // Directory dot "." and invalid bucket rejection
    const dotRes = await getMedia(
      new NextRequest("http://127.0.0.1:3000/api/media/reels/."),
      { params: Promise.resolve({ bucket: "reels", filename: "." }) }
    );
    expect(dotRes.status).toBe(404);

    const badBucketRes = await getMedia(
      new NextRequest("http://127.0.0.1:3000/api/media/private/secret.mp4"),
      { params: Promise.resolve({ bucket: "private", filename: "secret.mp4" }) }
    );
    expect(badBucketRes.status).toBe(400);
  });

  it("rejects malformed JSON and empty uploaded files with 400 on clip endpoints", async () => {
    const badJsonPost = await postClips(
      new NextRequest("http://127.0.0.1:3000/api/clips", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(badJsonPost.status).toBe(400);

    const emptyFd = new FormData();
    emptyFd.append("files", new File([], "empty.mp4", { type: "video/mp4" }));
    emptyFd.append("ugc_consent", "true");
    emptyFd.append("channel", "whatsapp");
    const emptyFilePost = await postClips(
      new NextRequest("http://127.0.0.1:3000/api/clips", {
        method: "POST",
        body: emptyFd,
      })
    );
    expect(emptyFilePost.status).toBe(400);

    const missingPatch = await patchClip(
      new NextRequest("http://127.0.0.1:3000/api/clips/nonexistent_clip_id", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: "nonexistent_clip_id" }) }
    );
    expect(missingPatch.status).toBe(404);

    const existingJobs = await listClipJobs();
    expect(existingJobs.length).toBeGreaterThan(0);
    const existingId = existingJobs[0].job_id;
    const badJsonPatch = await patchClip(
      new NextRequest(`http://127.0.0.1:3000/api/clips/${existingId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: "{bad",
      }),
      { params: Promise.resolve({ id: existingId }) }
    );
    expect(badJsonPatch.status).toBe(400);
  });

  it("handles 3 concurrent POST /api/clips submissions (including silent + odd-res .mov) with atomic store & temp isolation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-conc-"));
    const prevOffline = process.env.ENCORECUT_OFFLINE;
    const prevGemini = process.env.GEMINI_API_KEY;
    process.env.ENCORECUT_OFFLINE = "1";
    delete process.env.GEMINI_API_KEY;

    const createdIds: string[] = [];
    try {
      const silentClip = path.join(tmpDir, "silent.mp4");
      execFileSync(
        ffmpeg,
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=640x480:rate=30:duration=2.4",
          "-an",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          silentClip,
        ],
        { stdio: "ignore", windowsHide: true }
      );

      // Odd-dimension .mov to also exercise the non-MP4 even-dimension yuv420p transcode path in orchestrator.ts
      const oddMovClip = path.join(tmpDir, "odd-853x481.mov");
      execFileSync(
        ffmpeg,
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "rgbtestsrc=s=853x481:r=30:d=2.4",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:duration=2.4",
          "-c:v",
          "libx264rgb",
          "-preset",
          "ultrafast",
          "-c:a",
          "aac",
          "-shortest",
          oddMovClip,
        ],
        { stdio: "ignore", windowsHide: true }
      );

      const makeReq = (filePath: string, name: string, mode: string) => {
        const fd = new FormData();
        fd.append(
          "files",
          new File([fs.readFileSync(filePath)], name, { type: "video/mp4" })
        );
        fd.append("contact", "+40722000111");
        fd.append("channel", "whatsapp");
        fd.append("stage_qr", "main_stage");
        fd.append("ugc_consent", "true");
        fd.append("audio_mode", mode);
        return postClips(
          new NextRequest("http://127.0.0.1:3000/api/clips", {
            method: "POST",
            body: fd,
          })
        );
      };

      const responses = await Promise.all([
        makeReq(silentClip, "silent-a.mp4", "eq_master"),
        makeReq(silentClip, "silent-b.mp4", "replace"),
        makeReq(oddMovClip, "odd-c.mov", "eq_master"),
      ]);

      const jobs = await Promise.all(
        responses.map(async (res) => {
          expect(res.status).toBe(201);
          const json = (await res.json()) as {
            job: {
              job_id: string;
              outputs: { raw_video_url: string; rendered_reel_url: string };
            };
          };
          createdIds.push(json.job.job_id);
          return json.job;
        })
      );

      // Unique job IDs and unique output paths
      expect(new Set(jobs.map((j) => j.job_id)).size).toBe(3);
      expect(new Set(jobs.map((j) => j.outputs.rendered_reel_url)).size).toBe(3);

      // Verify every raw & rendered file exists and passes ffprobe (including even yuv420p on transcoded odd .mov)
      for (const job of jobs) {
        const rawPath = path.join(
          process.cwd(),
          "data",
          "runtime",
          "raw",
          path.basename(job.outputs.raw_video_url)
        );
        const reelPath = path.join(
          process.cwd(),
          "data",
          "runtime",
          "reels",
          path.basename(job.outputs.rendered_reel_url)
        );
        expect(fs.existsSync(rawPath)).toBe(true);
        expect(fs.existsSync(reelPath)).toBe(true);

        const rawProbed = probeFull(rawPath);
        expect(rawProbed.width % 2).toBe(0);
        expect(rawProbed.height % 2).toBe(0);
        expect(rawProbed.pixFmt).toBe("yuv420p");

        const reelProbed = probeFull(reelPath);
        expect(reelProbed.width).toBe(1080);
        expect(reelProbed.height).toBe(1920);
        expect(reelProbed.pixFmt).toBe("yuv420p");
        expect(reelProbed.videoCodec).toBe("h264");
        expect(reelProbed.audioCodec).toBe("aac");
        expect(reelProbed.durationSec).toBeGreaterThanOrEqual(2.0);
      }

      // Verify atomic JSON store contains all 3 jobs cleanly with valid JSON
      const jobsFile = path.join(process.cwd(), "data", "runtime", "jobs.json");
      const stored = JSON.parse(fs.readFileSync(jobsFile, "utf-8")) as Array<{
        job_id: string;
      }>;
      const storedIds = new Set(stored.map((j) => j.job_id));
      for (const id of createdIds) {
        expect(storedIds.has(id)).toBe(true);
      }
    } finally {
      if (prevOffline === undefined) delete process.env.ENCORECUT_OFFLINE;
      else process.env.ENCORECUT_OFFLINE = prevOffline;
      if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;

      // Clean up ONLY the 3 test jobs and their media files so data/runtime stays tidy
      if (createdIds.length > 0) {
        const removeSet = new Set(createdIds);
        const jobsFile = path.join(process.cwd(), "data", "runtime", "jobs.json");
        if (fs.existsSync(jobsFile)) {
          try {
            const list = JSON.parse(fs.readFileSync(jobsFile, "utf-8")) as Array<{
              job_id: string;
            }>;
            const cleaned = list.filter((j) => !removeSet.has(j.job_id));
            const tmp = `${jobsFile}.${process.pid}.clean.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(cleaned, null, 2), "utf-8");
            fs.renameSync(tmp, jobsFile);
          } catch {
            // Best-effort cleanup
          }
        }
        for (const id of createdIds) {
          fs.rmSync(path.join(process.cwd(), "data", "runtime", "raw", `${id}.mp4`), {
            force: true,
          });
          fs.rmSync(path.join(process.cwd(), "data", "runtime", "reels", `${id}.mp4`), {
            force: true,
          });
        }
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);
});
