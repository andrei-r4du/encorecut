import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";
import ffprobePath from "ffprobe-static";

const BASE_URL = process.env.ENCORECUT_BASE_URL || "http://127.0.0.1:3000";
const FFMPEG = ffmpegPath || "ffmpeg";
const FFPROBE = ffprobePath.path || "ffprobe";

function runFfmpeg(args) {
  return execFileSync(FFMPEG, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    timeout: 60_000,
    windowsHide: true,
  });
}

function probeMedia(filePath) {
  const out = execFileSync(
    FFPROBE,
    [
      "-v",
      "quiet",
      "-protocol_whitelist",
      "file,pipe",
      "-print_format",
      "json",
      "-show_streams",
      "-show_format",
      filePath,
    ],
    { encoding: "utf8", shell: false, timeout: 15_000, windowsHide: true }
  );
  const parsed = JSON.parse(out);
  const video = parsed.streams.find((s) => s.codec_type === "video");
  const audio = parsed.streams.find((s) => s.codec_type === "audio");
  return {
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    videoCodec: video?.codec_name ?? "",
    audioCodec: audio?.codec_name ?? "",
    durationSec: Number(parsed.format?.duration ?? 0),
    sizeBytes: Number(parsed.format?.size ?? 0),
    tags: parsed.format?.tags ?? {},
  };
}

function measureAudioStats(filePath) {
  const res = spawnSync(
    FFMPEG,
    [
      "-hide_banner",
      "-protocol_whitelist",
      "file,pipe",
      "-i",
      filePath,
      "-af",
      "volumedetect,astats=metadata=0:reset=0",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", shell: false, timeout: 30_000, windowsHide: true }
  );
  const stderr = res.stderr || "";

  const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const rmsMatch = stderr.match(/RMS level dB:\s*(-?\d+(?:\.\d+)?)/);

  return {
    meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
    maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null,
    rmsLevelDb: rmsMatch ? Number(rmsMatch[1]) : null,
  };
}

async function fetchDeezerPreview(query, outMp3Path) {
  const res = await fetch(
    `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`
  );
  assert.equal(res.ok, true, `Deezer search failed for "${query}"`);
  const json = await res.json();
  const hit = (json.data || []).find(
    (t) => typeof t.preview === "string" && t.preview.startsWith("http")
  );
  assert.ok(hit, `No Deezer preview found for "${query}"`);
  const audioRes = await fetch(hit.preview);
  assert.equal(audioRes.ok, true, `Failed to download Deezer preview for "${query}"`);
  const buf = Buffer.from(await audioRes.arrayBuffer());
  assert.ok(buf.byteLength > 10_000, "Downloaded preview MP3 too small");
  fs.writeFileSync(outMp3Path, buf);
  return {
    artist: hit.artist.name,
    trackTitle: hit.title_short || hit.title,
    previewUrl: hit.preview,
  };
}

function resolveRuntimeReelPath(renderedUrl) {
  const filename = path.basename(renderedUrl.split("?")[0]);
  return path.join(process.cwd(), "data", "runtime", "reels", filename);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-custom-verify-"));
  console.log(`[Verify Custom Media] Working in ${tmpDir} against ${BASE_URL}`);

  try {
    // =========================================================================
    // TEST 1: Non-preset song ("Daft Punk - One More Time") + eq_master mode
    // =========================================================================
    console.log("\n=== TEST 1: Non-Preset Detection + eq_master (Rescue & EQ Original Audio) ===");
    const daftMp3 = path.join(tmpDir, "daft-punk-preview.mp3");
    const daftMeta = await fetchDeezerPreview("Daft Punk One More Time", daftMp3);
    console.log(`  Fetched non-preset track via Deezer: ${daftMeta.artist} — ${daftMeta.trackTitle}`);

    const fixture1Path = path.join(tmpDir, "Daft Punk - One More Time (Live Phone).mp4");
    // Synthesize a 12s 1080x1920 vertical concert video mixing the real non-preset song with muddy crowd rumble + boxy 320Hz resonance + quiet raw level
    runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1080x1920:rate=24:duration=12",
      "-t",
      "12",
      "-i",
      daftMp3,
      "-f",
      "lavfi",
      "-i",
      "anoisesrc=color=pink:amplitude=0.08:duration=12",
      "-filter_complex",
      "[1:a]aresample=48000,aformat=channel_layouts=stereo,equalizer=f=320:t=q:w=1.2:g=7,equalizer=f=4500:t=q:w=1.8:g=5,volume=0.28[song];[2:a]aresample=48000,aformat=channel_layouts=stereo,lowpass=f=450,volume=0.32[rumble];[song][rumble]amix=inputs=2:duration=first:normalize=0[rawmix]",
      "-map",
      "0:v",
      "-map",
      "[rawmix]",
      "-metadata",
      `artist=${daftMeta.artist}`,
      "-metadata",
      `title=${daftMeta.trackTitle}`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-shortest",
      fixture1Path,
    ]);

    const raw1Stats = measureAudioStats(fixture1Path);
    console.log("  Fixture 1 raw audio stats:", raw1Stats);

    const fd1 = new FormData();
    fd1.append(
      "files",
      new Blob([fs.readFileSync(fixture1Path)], { type: "video/mp4" }),
      "Daft Punk - One More Time (Live Phone).mp4"
    );
    fd1.append("contact", "+40722990001");
    fd1.append("channel", "whatsapp");
    fd1.append("stage_qr", "main_stage");
    fd1.append("ugc_consent", "true");
    fd1.append("audio_mode", "eq_master");
    fd1.append("audio_mastering", "true");

    const res1 = await fetch(`${BASE_URL}/api/clips`, {
      method: "POST",
      body: fd1,
    });
    const json1 = await res1.json();
    assert.equal(res1.status, 201, `POST /api/clips (Test 1) failed: ${JSON.stringify(json1)}`);
    const job1 = json1.job;
    console.log(`  Job 1 created: ${job1.job_id} | detected: ${job1.audio_match.artist} — ${job1.audio_match.track_title} | mode: ${job1.meta?.audio_mode} | source: ${job1.meta?.detection_source}`);

    assert.match(job1.audio_match.artist, /daft punk/i, "Expected non-preset artist Daft Punk");
    assert.match(job1.audio_match.track_title, /one more time/i, "Expected non-preset track One More Time");
    assert.equal(job1.meta?.audio_mode, "eq_master");
    assert.ok(
      job1.meta?.mastering_chain?.includes("highpass") &&
        job1.meta?.mastering_chain?.includes("eq(") &&
        job1.meta?.mastering_chain?.includes("loudnorm"),
      `Expected full eq_master chain, got: ${job1.meta?.mastering_chain}`
    );

    const out1Path = resolveRuntimeReelPath(job1.outputs.rendered_reel_url);
    assert.ok(fs.existsSync(out1Path), `Rendered output missing: ${out1Path}`);
    const probe1 = probeMedia(out1Path);
    const out1Stats = measureAudioStats(out1Path);
    console.log("  Fixture 1 rendered ffprobe:", {
      dims: `${probe1.width}x${probe1.height}`,
      codecs: `${probe1.videoCodec}/${probe1.audioCodec}`,
      durationSec: Number(probe1.durationSec.toFixed(2)),
    });
    console.log("  Fixture 1 mastered audio stats:", out1Stats);

    assert.equal(probe1.width, 1080);
    assert.equal(probe1.height, 1920);
    assert.equal(probe1.videoCodec, "h264");
    assert.equal(probe1.audioCodec, "aac");
    assert.ok(probe1.durationSec >= 8, "Duration should be >= 8s");
    assert.ok(
      raw1Stats.meanVolumeDb !== null &&
        out1Stats.meanVolumeDb !== null &&
        Math.abs(out1Stats.meanVolumeDb - raw1Stats.meanVolumeDb) >= 1.5,
      `Expected measurable EQ/loudnorm audio transformation (raw=${raw1Stats.meanVolumeDb}dB vs mastered=${out1Stats.meanVolumeDb}dB)`
    );

    // =========================================================================
    // TEST 2: Live Catalog Search (/api/tracks/search) + replace mode ("The Weeknd - Blinding Lights")
    // =========================================================================
    console.log("\n=== TEST 2: Live Catalog Search + replace Mode (The Weeknd - Blinding Lights) ===");
    const searchRes = await fetch(
      `${BASE_URL}/api/tracks/search?q=${encodeURIComponent("The Weeknd Blinding Lights")}&limit=6`
    );
    assert.equal(searchRes.status, 200, "GET /api/tracks/search failed");
    const searchJson = await searchRes.json();
    assert.ok(
      Array.isArray(searchJson.tracks) && searchJson.tracks.length > 0,
      "Expected non-empty search results from /api/tracks/search"
    );
    const weekndTrack = searchJson.tracks[0];
    console.log(`  Live search match: ${weekndTrack.artist} — ${weekndTrack.track_title} (${weekndTrack.source})`);
    assert.match(weekndTrack.artist, /weeknd/i);
    assert.match(weekndTrack.track_title, /blinding lights/i);

    const fixture2Path = path.join(tmpDir, "IMG_9921.mp4");
    // Untagged phone video with noisy crowd hiss & distant thump (not a preset artist)
    runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1080x1920:rate=24:duration=12",
      "-f",
      "lavfi",
      "-i",
      "anoisesrc=color=brown:amplitude=0.05:duration=12",
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-shortest",
      fixture2Path,
    ]);

    const raw2Stats = measureAudioStats(fixture2Path);
    console.log("  Fixture 2 raw audio stats:", raw2Stats);

    const fd2 = new FormData();
    fd2.append(
      "files",
      new Blob([fs.readFileSync(fixture2Path)], { type: "video/mp4" }),
      "IMG_9921.mp4"
    );
    fd2.append("contact", "+40722990002");
    fd2.append("channel", "whatsapp");
    fd2.append("stage_qr", "arena_stage");
    fd2.append("ugc_consent", "true");
    fd2.append("audio_mode", "replace");
    fd2.append("crowd_bed_pct", "12");
    fd2.append("audio_mastering", "true");
    fd2.append("override_artist", weekndTrack.artist);
    fd2.append("override_track_title", weekndTrack.track_title);
    fd2.append("override_preview_url", weekndTrack.preview_url);
    if (weekndTrack.album_cover_medium) {
      fd2.append("override_cover_medium", weekndTrack.album_cover_medium);
    }
    if (weekndTrack.album_cover_xl) {
      fd2.append("override_cover_xl", weekndTrack.album_cover_xl);
    }
    if (weekndTrack.stream_url) {
      fd2.append("override_stream_url", weekndTrack.stream_url);
    }

    const res2 = await fetch(`${BASE_URL}/api/clips`, {
      method: "POST",
      body: fd2,
    });
    const json2 = await res2.json();
    assert.equal(res2.status, 201, `POST /api/clips (Test 2) failed: ${JSON.stringify(json2)}`);
    const job2 = json2.job;
    console.log(`  Job 2 created: ${job2.job_id} | track: ${job2.audio_match.artist} — ${job2.audio_match.track_title} | preview: ${job2.audio_match.studio_preview_url} | crowdBed: ${job2.meta?.crowd_bed_pct}%`);

    assert.match(job2.audio_match.artist, /weeknd/i);
    assert.match(job2.audio_match.track_title, /blinding lights/i);
    assert.match(
      job2.audio_match.studio_preview_url,
      /^\/api\/media\/previews\/deezer-/,
      "Expected non-preset Deezer preview cached locally under /api/media/previews/deezer-..."
    );
    assert.equal(job2.meta?.audio_mode, "replace");
    assert.equal(job2.meta?.crowd_bed_pct, 12);

    const out2Path = resolveRuntimeReelPath(job2.outputs.rendered_reel_url);
    assert.ok(fs.existsSync(out2Path), `Rendered output missing: ${out2Path}`);
    const probe2 = probeMedia(out2Path);
    const out2Stats = measureAudioStats(out2Path);
    console.log("  Fixture 2 rendered ffprobe:", {
      dims: `${probe2.width}x${probe2.height}`,
      codecs: `${probe2.videoCodec}/${probe2.audioCodec}`,
      durationSec: Number(probe2.durationSec.toFixed(2)),
    });
    console.log("  Fixture 2 replaced audio stats:", out2Stats);

    assert.equal(probe2.width, 1080);
    assert.equal(probe2.height, 1920);
    assert.equal(probe2.videoCodec, "h264");
    assert.equal(probe2.audioCodec, "aac");
    assert.ok(probe2.durationSec >= 8, "Duration should be >= 8s");
    assert.ok(
      raw2Stats.meanVolumeDb !== null &&
        out2Stats.meanVolumeDb !== null &&
        Math.abs(out2Stats.meanVolumeDb - raw2Stats.meanVolumeDb) >= 3.0,
      `Expected dramatic audio replacement change (raw=${raw2Stats.meanVolumeDb}dB vs replaced=${out2Stats.meanVolumeDb}dB)`
    );

    console.log("\n✅ ALL NON-PRESET MEDIA DETECTION, EQ/MASTER & STUDIO REPLACE CHECKS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("\n❌ NON-PRESET MEDIA VERIFICATION FAILED:", err);
  process.exit(1);
});
