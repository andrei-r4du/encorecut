import fs from "node:fs";
import path from "node:path";
import { DEFAULT_BPM, DEFAULT_FPS, DEFAULT_DURATION_SEC } from "./timeline.mjs";

const STORYBOARD_KEYFRAMES = [
  { beatFrac: 0.5 / 48, tag: "BAR 01 · BEAT 01", title: "LIVE SHOW. (RAW MIC HOOK)" },
  { beatFrac: 4.5 / 48, tag: "BAR 02 · BEAT 05", title: "NOT ANYMORE. (VOLT FLASH)" },
  { beatFrac: 8.6 / 48, tag: "BAR 03 · BEAT 09", title: "HARD DROP · STUDIO SPECTRUM" },
  { beatFrac: 12.6 / 48, tag: "BAR 04 · BEAT 13", title: "CAPTURE & AUDIO LAB PHONE" },
  { beatFrac: 15.5 / 48, tag: "BAR 04 · BEAT 16", title: "REEL CINEMA · 9:16 A/B LISTEN" },
  { beatFrac: 22.8 / 48, tag: "BAR 06 · BEAT 23", title: "WAR ROOM · LIVE SUPERCUTS" },
  { beatFrac: 27.6 / 48, tag: "BAR 07 · BEAT 28", title: "SOLAR SYSTEM · 5 REAL PLANETS" },
  { beatFrac: 45.4 / 48, tag: "BAR 12 · BEAT 46", title: "ENCORECUT · IMPACT SLAM" },
];

/**
 * Captures 8 curated key frames from the 16:9 reveal and composes an annotated
 * high-resolution contact sheet (tools/reveal-studio/out/storyboard.png).
 */
export async function generateStoryboard({
  browser,
  serverUrl,
  outputPath,
  bpm = DEFAULT_BPM,
  fps = DEFAULT_FPS,
  durationSec = DEFAULT_DURATION_SEC,
}) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const totalFrames = Math.round(durationSec * fps);

  // Step 1: Capture 8 crisp 16:9 frames at 960x540 (renders fast & ultra-sharp)
  const capW = 960;
  const capH = 540;
  const srcContext = await browser.newContext({
    viewport: { width: capW, height: capH },
    deviceScaleFactor: 1,
  });
  const srcPage = await srcContext.newPage();
  await srcPage.goto(`${serverUrl}/index.html`, { waitUntil: "networkidle" });
  await srcPage.evaluate((opts) => window.__initStudio(opts), {
    width: capW,
    height: capH,
    bpm,
    fps,
  });

  // Render thumbnails directly from the native 1920x1080 canvas scaled cleanly down!
  // Actually let's render at exact 1920x1080 so font/px sizes match the exported 16:9 video 1:1!
  await srcContext.close();

  const fullContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });
  const fullPage = await fullContext.newPage();
  await fullPage.goto(`${serverUrl}/index.html`, { waitUntil: "networkidle" });
  await fullPage.evaluate((opts) => window.__initStudio(opts), {
    width: 1920,
    height: 1080,
    bpm,
    fps,
  });

  const frames = [];
  for (const kf of STORYBOARD_KEYFRAMES) {
    const frameIndex = Math.min(totalFrames - 1, Math.max(0, Math.round(kf.beatFrac * totalFrames)));
    const info = await fullPage.evaluate(
      ([idx, total]) => window.__renderFrame(idx, total),
      [frameIndex, totalFrames]
    );
    const dataUrl = await fullPage.evaluate(() => {
      const src = document.getElementById("stage");
      const thumb = document.createElement("canvas");
      thumb.width = 560;
      thumb.height = 315;
      const tctx = thumb.getContext("2d");
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = "high";
      tctx.drawImage(src, 0, 0, 560, 315);
      return thumb.toDataURL("image/png");
    });
    frames.push({
      ...kf,
      frameIndex,
      timeSec: info.timeSec,
      beatNumber: info.beatNumber,
      dataUrl,
    });
  }
  await fullContext.close();

  // Step 2: Compose sleek 4x2 contact sheet board in Chromium using bundled fonts
  const boardW = 2400;
  const boardH = 920;
  const boardCtx = await browser.newContext({
    viewport: { width: boardW, height: boardH },
    deviceScaleFactor: 1,
  });
  const boardPage = await boardCtx.newPage();
  await boardPage.goto(`${serverUrl}/index.html`, { waitUntil: "networkidle" });

  await boardPage.setContent(
    `<!DOCTYPE html>
<html>
<head>
<style>
  @font-face {
    font-family: "Space Grotesk";
    src: url("${serverUrl}/fonts/space-grotesk/space-grotesk-latin-700-normal.woff2") format("woff2");
    font-weight: 700;
  }
  @font-face {
    font-family: "JetBrains Mono";
    src: url("${serverUrl}/fonts/jetbrains-mono/jetbrains-mono-latin-700-normal.woff2") format("woff2");
    font-weight: 700;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${boardW}px;
    height: ${boardH}px;
    background: #07070A;
    color: #F7F7F2;
    font-family: "Space Grotesk", sans-serif;
    padding: 36px 44px;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid rgba(247,247,242,0.14);
    padding-bottom: 16px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 14px;
    font-size: 28px;
    font-weight: 700;
    letter-spacing: -0.03em;
  }
  .dot {
    width: 12px;
    height: 12px;
    border-radius: 99px;
    background: #D9FF00;
    box-shadow: 0 0 14px #D9FF00;
  }
  .meta {
    font-family: "JetBrains Mono", monospace;
    font-size: 14px;
    color: #00E5FF;
    letter-spacing: 0.1em;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 24px;
    flex: 1;
  }
  .card {
    background: #111318;
    border: 1px solid rgba(247,247,242,0.14);
    border-radius: 14px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .card img {
    width: 100%;
    height: 315px;
    object-fit: cover;
    display: block;
    background: #000;
  }
  .cap {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .cap-top {
    display: flex;
    justify-content: space-between;
    font-family: "JetBrains Mono", monospace;
    font-size: 12px;
    color: #D9FF00;
    letter-spacing: 0.08em;
  }
  .cap-title {
    font-size: 15px;
    font-weight: 700;
    color: #F7F7F2;
    letter-spacing: -0.01em;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="brand"><span class="dot"></span>ENCORECUT REVEAL STUDIO // 8-FRAME STORYBOARD</div>
    <div class="meta">${Math.round(bpm)} BPM · ${fps}FPS · ${durationSec.toFixed(2)}S · 1,200 FRAMES · 16:9 &amp; 9:16</div>
  </div>
  <div class="grid">
    ${frames
      .map(
        (fr, i) => `
      <div class="card">
        <img src="${fr.dataUrl}" />
        <div class="cap">
          <div class="cap-top">
            <span>0${i + 1} · ${fr.tag}</span>
            <span>${fr.timeSec.toFixed(2)}s (F${String(fr.frameIndex).padStart(4, "0")})</span>
          </div>
          <div class="cap-title">${fr.title}</div>
        </div>
      </div>`
      )
      .join("")}
  </div>
</body>
</html>`,
    { waitUntil: "networkidle" }
  );

  await boardPage.evaluate(() => document.fonts.ready);
  await boardPage.screenshot({ path: outputPath, type: "png" });
  await boardCtx.close();

  console.log(`[reveal-studio] Storyboard exported -> ${outputPath}`);
  return { outputPath, frames: frames.map(({ dataUrl, ...rest }) => rest) };
}
