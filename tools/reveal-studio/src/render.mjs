import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { resolveBrowserExecutable } from "./binaries.mjs";
import { DEFAULT_BPM, DEFAULT_FPS, DEFAULT_DURATION_SEC } from "./timeline.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..", "..");
const UNIVERSES_ROOT = path.join(REPO_ROOT, "public", "assets", "universes");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function safeJoin(rootDir, relPath) {
  const cleaned = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.resolve(rootDir, cleaned);
  if (!full.startsWith(path.resolve(rootDir))) return null;
  return full;
}

export function startAssetServer() {
  const routes = [
    { prefix: "/scene/", dir: path.join(STUDIO_ROOT, "src", "scene") },
    { prefix: "/shared/", dir: path.join(STUDIO_ROOT, "src") },
    {
      prefix: "/fonts/space-grotesk/",
      dir: path.join(STUDIO_ROOT, "node_modules", "@fontsource", "space-grotesk", "files"),
    },
    {
      prefix: "/fonts/jetbrains-mono/",
      dir: path.join(STUDIO_ROOT, "node_modules", "@fontsource", "jetbrains-mono", "files"),
    },
    { prefix: "/assets/universes/", dir: UNIVERSES_ROOT },
  ];

  const server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      if (urlPath === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (urlPath === "/" || urlPath === "/index.html") {
        const htmlPath = path.join(STUDIO_ROOT, "src", "scene", "index.html");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(htmlPath).pipe(res);
        return;
      }

      for (const r of routes) {
        if (urlPath.startsWith(r.prefix)) {
          const rel = urlPath.slice(r.prefix.length);
          const full = safeJoin(r.dir, rel);
          if (full && fs.existsSync(full) && fs.statSync(full).isFile()) {
            const ext = path.extname(full).toLowerCase();
            res.writeHead(200, {
              "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
              "Cache-Control": "no-store",
            });
            fs.createReadStream(full).pipe(res);
            return;
          }
        }
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(err?.message || err));
    }
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

export async function launchHeadlessBrowser() {
  const executablePath = resolveBrowserExecutable();
  const launchOpts = {
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--font-render-hinting=none",
      "--force-color-profile=srgb",
    ],
  };
  if (executablePath) {
    launchOpts.executablePath = executablePath;
  }
  return chromium.launch(launchOpts);
}

function writeBufferWithBackpressure(stream, buffer) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      stream.removeListener("drain", onDrain);
      reject(err);
    };
    const onDrain = () => {
      stream.removeListener("error", onError);
      resolve();
    };
    stream.once("error", onError);
    if (stream.write(buffer)) {
      stream.removeListener("error", onError);
      resolve();
    } else {
      stream.once("drain", onDrain);
    }
  });
}

/**
 * Renders a deterministic 60fps MP4 by invoking window.__renderFrame(frameIndex, totalFrames)
 * in headless Chromium and piping lossless PNG frames straight into FFmpeg (libx264 -crf 16).
 */
export async function renderVideoFormat({
  browser,
  serverUrl,
  ffmpegPath,
  audioPath,
  outputPath,
  width,
  height,
  bpm = DEFAULT_BPM,
  fps = DEFAULT_FPS,
  durationSec = DEFAULT_DURATION_SEC,
  label = `${width}x${height}`,
}) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const totalFrames = Math.round(durationSec * fps);

  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto(`${serverUrl}/index.html`, { waitUntil: "networkidle" });
  const initInfo = await page.evaluate(
    (opts) => window.__initStudio(opts),
    { width, height, bpm, fps }
  );

  if (!initInfo?.ready || (initInfo.planetsLoaded?.length || 0) < 5) {
    throw new Error(`Studio init incomplete for ${label}: ${JSON.stringify(initInfo)}`);
  }

  const cdp = await context.newCDPSession(page);

  const ffmpegArgs = [
    "-y",
    "-framerate", String(fps),
    "-f", "image2pipe",
    "-vcodec", "png",
    "-i", "pipe:0",
    "-i", audioPath,
    "-map", "0:v:0",
    "-map", "1:a:0",
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "16",
    "-pix_fmt", "yuv420p",
    "-r", String(fps),
    "-movflags", "+faststart",
    "-c:a", "copy",
    "-t", durationSec.toFixed(3),
    outputPath,
  ];

  const ffmpeg = spawn(ffmpegPath, ffmpegArgs, { stdio: ["pipe", "ignore", "pipe"] });
  let ffmpegStderr = "";
  ffmpeg.stderr.on("data", (d) => {
    ffmpegStderr += d.toString();
  });

  const ffmpegExit = new Promise((resolve, reject) => {
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg render failed for ${label} (exit ${code}):\n${ffmpegStderr.slice(-1500)}`));
    });
  });

  const startMs = Date.now();
  console.log(`[reveal-studio] Rendering ${label} (${width}x${height} @ ${fps}fps, ${totalFrames} frames, ${bpm} BPM)...`);

  try {
    for (let f = 0; f < totalFrames; f++) {
      await page.evaluate(([idx, total]) => window.__renderFrame(idx, total), [f, totalFrames]);
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        optimizeForSpeed: true,
      });
      const pngBuf = Buffer.from(data, "base64");
      await writeBufferWithBackpressure(ffmpeg.stdin, pngBuf);

      if ((f + 1) % 150 === 0 || f === totalFrames - 1) {
        const elapsed = (Date.now() - startMs) / 1000;
        const rate = ((f + 1) / Math.max(0.01, elapsed)).toFixed(1);
        const pct = Math.round(((f + 1) / totalFrames) * 100);
        console.log(`  [${label}] ${f + 1}/${totalFrames} (${pct}%) — ${elapsed.toFixed(1)}s (${rate} fps)`);
      }
    }
  } finally {
    ffmpeg.stdin.end();
    await cdp.detach().catch(() => {});
    await context.close().catch(() => {});
  }

  await ffmpegExit;

  if (consoleErrors.length > 0) {
    throw new Error(`Browser errors during ${label} render:\n${consoleErrors.join("\n")}`);
  }

  const stat = fs.statSync(outputPath);
  const totalSec = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(`[reveal-studio] Finished ${label} -> ${outputPath} (${(stat.size / (1024 * 1024)).toFixed(2)} MB in ${totalSec}s)`);
  return { outputPath, bytes: stat.size, elapsedSec: Number(totalSec) };
}

/**
 * Validates an exported MP4 via ffprobe against exact expected dimensions, codecs, fps, and duration.
 */
export function verifyMp4WithFfprobe({
  ffprobePath,
  filePath,
  expectedWidth,
  expectedHeight,
  expectedFps = DEFAULT_FPS,
  expectedDurationSec = DEFAULT_DURATION_SEC,
}) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing video file for verification: ${filePath}`);
  }

  const raw = execFileSync(
    ffprobePath,
    ["-v", "error", "-show_format", "-show_streams", "-of", "json", filePath],
    { encoding: "utf8" }
  );
  const data = JSON.parse(raw);
  const vStream = (data.streams || []).find((s) => s.codec_type === "video");
  const aStream = (data.streams || []).find((s) => s.codec_type === "audio");

  const errors = [];
  if (!vStream) errors.push("Missing video stream");
  if (!aStream) errors.push("Missing audio stream");

  let parsedFps = 0;
  if (vStream) {
    const [num, den] = String(vStream.avg_frame_rate || vStream.r_frame_rate || "0/1").split("/").map(Number);
    parsedFps = den ? num / den : 0;
    if (vStream.codec_name !== "h264") errors.push(`Expected video codec h264, got ${vStream.codec_name}`);
    if (vStream.pix_fmt !== "yuv420p") errors.push(`Expected pix_fmt yuv420p, got ${vStream.pix_fmt}`);
    if (vStream.width !== expectedWidth || vStream.height !== expectedHeight) {
      errors.push(`Expected ${expectedWidth}x${expectedHeight}, got ${vStream.width}x${vStream.height}`);
    }
    if (Math.abs(parsedFps - expectedFps) > 0.1) {
      errors.push(`Expected ${expectedFps}fps, got ${parsedFps.toFixed(2)}fps`);
    }
  }

  if (aStream) {
    if (aStream.codec_name !== "aac") errors.push(`Expected audio codec aac, got ${aStream.codec_name}`);
    if (Number(aStream.channels) !== 2) errors.push(`Expected 2 audio channels, got ${aStream.channels}`);
  }

  const duration = Number(data.format?.duration || 0);
  if (Math.abs(duration - expectedDurationSec) > 0.08) {
    errors.push(`Expected duration ~${expectedDurationSec.toFixed(2)}s, got ${duration.toFixed(3)}s`);
  }

  const summary = {
    filePath,
    sizeMB: Number((Number(data.format?.size || 0) / (1024 * 1024)).toFixed(2)),
    durationSec: Number(duration.toFixed(3)),
    video: vStream
      ? {
          codec: vStream.codec_name,
          width: vStream.width,
          height: vStream.height,
          fps: Number(parsedFps.toFixed(2)),
          pixFmt: vStream.pix_fmt,
          nbFrames: Number(vStream.nb_frames || 0),
        }
      : null,
    audio: aStream
      ? {
          codec: aStream.codec_name,
          sampleRate: Number(aStream.sample_rate || 0),
          channels: Number(aStream.channels || 0),
          bitRateKbps: Math.round(Number(aStream.bit_rate || 0) / 1000),
        }
      : null,
    ok: errors.length === 0,
    errors,
  };

  if (errors.length > 0) {
    throw new Error(`ffprobe verification failed for ${filePath}:\n - ${errors.join("\n - ")}`);
  }

  return summary;
}
