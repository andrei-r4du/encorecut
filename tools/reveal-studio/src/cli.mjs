#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveFfmpeg, resolveFfprobe } from "./binaries.mjs";
import { prepareAudioTrack } from "./audio-synth.mjs";
import {
  startAssetServer,
  launchHeadlessBrowser,
  renderVideoFormat,
  verifyMp4WithFfprobe,
} from "./render.mjs";
import { generateStoryboard } from "./storyboard.mjs";
import { DEFAULT_BPM, DEFAULT_FPS, DEFAULT_DURATION_SEC } from "./timeline.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");

function printHelp() {
  console.log(`
EncoreCut Reveal Studio — 144 BPM 60fps Launch Film Generator

Usage:
  node src/cli.mjs [options]

Options:
  --format <16x9|9x16|both>   Output format(s) to render (default: both)
  --bpm <number>              Tempo in BPM for beat-grid sync (default: 144)
  --music <audio-path>        Use custom MP3/WAV/M4A track instead of built-in DSP synth
  --out <dir>                 Output directory (default: tools/reveal-studio/out)
  --fps <number>              Framerate (default: 60)
  --duration <seconds>        Exact video duration in seconds (default: 20.0)
  --storyboard-only           Only export the 8-frame storyboard contact sheet
  --audio-only                Only synthesize/prepare the 20.0s AAC audio track
  --verify-only               Run ffprobe verification on existing output MP4 files
  --keep-audio                Keep intermediate soundtrack.m4a in the output directory
  -h, --help                  Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    format: "both",
    bpm: DEFAULT_BPM,
    fps: DEFAULT_FPS,
    durationSec: DEFAULT_DURATION_SEC,
    music: null,
    outDir: path.join(STUDIO_ROOT, "out"),
    storyboardOnly: false,
    audioOnly: false,
    verifyOnly: false,
    keepAudio: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--format") {
      opts.format = String(argv[++i] || "both").toLowerCase();
    } else if (arg === "--bpm") {
      opts.bpm = Number(argv[++i]);
    } else if (arg === "--fps") {
      opts.fps = Number(argv[++i]);
    } else if (arg === "--duration") {
      opts.durationSec = Number(argv[++i]);
    } else if (arg === "--music") {
      opts.music = argv[++i] || null;
    } else if (arg === "--out") {
      opts.outDir = path.resolve(argv[++i] || opts.outDir);
    } else if (arg === "--storyboard-only") {
      opts.storyboardOnly = true;
    } else if (arg === "--audio-only") {
      opts.audioOnly = true;
    } else if (arg === "--verify-only") {
      opts.verifyOnly = true;
    } else if (arg === "--keep-audio") {
      opts.keepAudio = true;
    } else {
      throw new Error(`Unknown CLI option: ${arg}`);
    }
  }

  if (!["16x9", "9x16", "both"].includes(opts.format)) {
    throw new Error(`Invalid --format "${opts.format}". Expected 16x9, 9x16, or both.`);
  }
  if (!Number.isFinite(opts.bpm) || opts.bpm < 60 || opts.bpm > 240) {
    throw new Error(`Invalid --bpm "${opts.bpm}". Expected a number between 60 and 240.`);
  }
  if (!Number.isFinite(opts.fps) || opts.fps < 24 || opts.fps > 120) {
    throw new Error(`Invalid --fps "${opts.fps}". Expected a number between 24 and 120.`);
  }
  if (!Number.isFinite(opts.durationSec) || opts.durationSec < 4 || opts.durationSec > 120) {
    throw new Error(`Invalid --duration "${opts.durationSec}". Expected seconds between 4 and 120.`);
  }

  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const ffmpegPath = resolveFfmpeg();
  const ffprobePath = resolveFfprobe();
  fs.mkdirSync(opts.outDir, { recursive: true });

  const out16x9 = path.join(opts.outDir, "encorecut-reveal-16x9.mp4");
  const out9x16 = path.join(opts.outDir, "encorecut-reveal-9x16.mp4");
  const storyboardPath = path.join(opts.outDir, "storyboard.png");

  if (opts.verifyOnly) {
    console.log("[reveal-studio] Running ffprobe verification...");
    const reports = [];
    if (opts.format === "both" || opts.format === "16x9") {
      reports.push(
        verifyMp4WithFfprobe({
          ffprobePath,
          filePath: out16x9,
          expectedWidth: 1920,
          expectedHeight: 1080,
          expectedFps: opts.fps,
          expectedDurationSec: opts.durationSec,
        })
      );
    }
    if (opts.format === "both" || opts.format === "9x16") {
      reports.push(
        verifyMp4WithFfprobe({
          ffprobePath,
          filePath: out9x16,
          expectedWidth: 1080,
          expectedHeight: 1920,
          expectedFps: opts.fps,
          expectedDurationSec: opts.durationSec,
        })
      );
    }
    console.log(JSON.stringify(reports, null, 2));
    return;
  }

  // Prepare audio soundtrack (synthesized 144 BPM DSP or custom --music)
  const tmpDir = path.join(STUDIO_ROOT, "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const audioPath = opts.keepAudio || opts.audioOnly
    ? path.join(opts.outDir, `encorecut-soundtrack-${Math.round(opts.bpm)}bpm.m4a`)
    : path.join(tmpDir, `soundtrack-${Date.now()}.m4a`);

  if (!opts.storyboardOnly) {
    console.log(
      opts.music
        ? `[reveal-studio] Adapting custom audio "${opts.music}" to ${opts.durationSec.toFixed(2)}s (${opts.bpm} BPM grid)...`
        : `[reveal-studio] Synthesizing ${opts.bpm} BPM stereo electronic soundtrack (${opts.durationSec.toFixed(2)}s, 48kHz -> AAC 192k)...`
    );
    await prepareAudioTrack({
      ffmpegPath,
      outputPath: audioPath,
      bpm: opts.bpm,
      durationSec: opts.durationSec,
      customMusicPath: opts.music,
    });
    console.log(`[reveal-studio] Audio track ready -> ${audioPath}`);
    if (opts.audioOnly) return;
  }

  // Boot local static server + headless Chromium
  const assetServer = await startAssetServer();
  const browser = await launchHeadlessBrowser();

  try {
    const reports = [];

    if (!opts.storyboardOnly) {
      if (opts.format === "both" || opts.format === "16x9") {
        await renderVideoFormat({
          browser,
          serverUrl: assetServer.url,
          ffmpegPath,
          audioPath,
          outputPath: out16x9,
          width: 1920,
          height: 1080,
          bpm: opts.bpm,
          fps: opts.fps,
          durationSec: opts.durationSec,
          label: "16x9",
        });
        reports.push(
          verifyMp4WithFfprobe({
            ffprobePath,
            filePath: out16x9,
            expectedWidth: 1920,
            expectedHeight: 1080,
            expectedFps: opts.fps,
            expectedDurationSec: opts.durationSec,
          })
        );
      }

      if (opts.format === "both" || opts.format === "9x16") {
        await renderVideoFormat({
          browser,
          serverUrl: assetServer.url,
          ffmpegPath,
          audioPath,
          outputPath: out9x16,
          width: 1080,
          height: 1920,
          bpm: opts.bpm,
          fps: opts.fps,
          durationSec: opts.durationSec,
          label: "9x16",
        });
        reports.push(
          verifyMp4WithFfprobe({
            ffprobePath,
            filePath: out9x16,
            expectedWidth: 1080,
            expectedHeight: 1920,
            expectedFps: opts.fps,
            expectedDurationSec: opts.durationSec,
          })
        );
      }
    }

    // Export 8-frame contact sheet storyboard
    await generateStoryboard({
      browser,
      serverUrl: assetServer.url,
      outputPath: storyboardPath,
      bpm: opts.bpm,
      fps: opts.fps,
      durationSec: opts.durationSec,
    });

    if (reports.length > 0) {
      console.log("\n[reveal-studio] FFPROBE VERIFICATION PASSED:");
      console.log(JSON.stringify(reports, null, 2));
    }
  } finally {
    await browser.close().catch(() => {});
    await assetServer.close().catch(() => {});
    if (!opts.keepAudio && !opts.audioOnly && fs.existsSync(audioPath)) {
      fs.rmSync(audioPath, { force: true });
    }
  }
}

main().catch((err) => {
  console.error(`\n[reveal-studio] ERROR: ${err?.stack || err}`);
  process.exit(1);
});
