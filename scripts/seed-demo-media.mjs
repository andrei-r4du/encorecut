import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import { renderAnimatedConcertSceneMp4 } from "../src/lib/pipeline/concert-motion-core.mjs";

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const IF_NEEDED = process.argv.includes("--if-needed");

// Auto-load .env.local / .env when running standalone via `npm run seed`
for (const envFile of [".env.local", ".env"]) {
  const full = path.join(ROOT, envFile);
  if (!fs.existsSync(full)) continue;
  for (const line of fs.readFileSync(full, "utf-8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const RUNTIME_DIR = path.join(ROOT, "data", "runtime");
const SEED_FLAG = path.join(RUNTIME_DIR, "seeded.flag");
const PREVIEWS_DIR = path.join(ROOT, "public", "seed", "previews");
const RAW_DIR = path.join(ROOT, "public", "seed", "raw");
const CUSTOM_CLIPS_DIR = path.join(ROOT, "custom-concert-clips");
const STOCK_CACHE_DIR = path.join(RUNTIME_DIR, "stock");
const RUNTIME_RAW_DIR = path.join(RUNTIME_DIR, "raw");
const RUNTIME_REELS_DIR = path.join(RUNTIME_DIR, "reels");
const RUNTIME_PREVIEWS_DIR = path.join(RUNTIME_DIR, "previews");
const RUNTIME_SUPERCUTS_DIR = path.join(RUNTIME_DIR, "supercuts");
const TIMETABLE_PATH = path.join(ROOT, "data", "stage-timetable.json");

function resolveFfmpeg() {
  const probe = spawnSync("ffmpeg", ["-version"], {
    stdio: "ignore",
    timeout: 4000,
    windowsHide: true,
  });
  if (probe.status === 0) return "ffmpeg";
  const staticPath = require("ffmpeg-static");
  if (staticPath && fs.existsSync(staticPath)) return staticPath;
  throw new Error("Could not resolve ffmpeg binary for seeding.");
}

function runFfmpeg(ffmpegBin, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (d) => {
      stderr += d.toString("utf-8");
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed (${code}): ${stderr.slice(-700)}`));
    });
  });
}

function loadFonts() {
  const sg500 = fs.readFileSync(
    path.join(
      ROOT,
      "node_modules",
      "@fontsource",
      "space-grotesk",
      "files",
      "space-grotesk-latin-500-normal.woff"
    )
  );
  const sg700 = fs.readFileSync(
    path.join(
      ROOT,
      "node_modules",
      "@fontsource",
      "space-grotesk",
      "files",
      "space-grotesk-latin-700-normal.woff"
    )
  );
  const fonts = [
    { name: "Space Grotesk", data: sg500, weight: 500, style: "normal" },
    { name: "Space Grotesk", data: sg700, weight: 700, style: "normal" },
  ];
  try {
    const jm700 = fs.readFileSync(
      path.join(
        ROOT,
        "node_modules",
        "@fontsource",
        "jetbrains-mono",
        "files",
        "jetbrains-mono-latin-700-normal.woff"
      )
    );
    fonts.push({
      name: "JetBrains Mono",
      data: jm700,
      weight: 700,
      style: "normal",
    });
  } catch {
    // Space Grotesk fallback
  }
  return fonts;
}

async function renderPng(element, width, height, fonts, outputPath) {
  const svg = await satori(element, { width, height, fonts });
  const resvg = new Resvg(svg, {
    font: { loadSystemFonts: false },
    fitTo: { mode: "width", value: width },
  });
  fs.writeFileSync(outputPath, resvg.render().asPng());
}

/**
 * Fetches real 30-second studio preview MP3 + official album cover from keyless Deezer Public API.
 */
async function fetchDeezerPreviewAndArtwork(slot, outMp3Path) {
  if (process.env.ENCORECUT_OFFLINE === "1") return null;

  const urls = [
    `https://api.deezer.com/search/track?q=${encodeURIComponent(`artist:"${slot.artist}" track:"${slot.track_title}"`)}&limit=5`,
    `https://api.deezer.com/search?q=${encodeURIComponent(`${slot.artist} ${slot.track_title}`)}&limit=5`,
  ];

  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;

      const json = await res.json();
      const hit = (json.data || []).find(
        (item) =>
          typeof item?.preview === "string" &&
          item.preview.trim().startsWith("http")
      );
      if (!hit) continue;

      const dlController = new AbortController();
      const dlTimer = setTimeout(() => dlController.abort(), 12000);
      const mp3Res = await fetch(hit.preview, { signal: dlController.signal });
      clearTimeout(dlTimer);
      if (!mp3Res.ok) continue;

      const mp3Buf = Buffer.from(await mp3Res.arrayBuffer());
      if (mp3Buf.byteLength < 25_000) continue;

      fs.writeFileSync(outMp3Path, mp3Buf);

      const coverXl = hit.album?.cover_xl || slot.album_cover_xl || "";
      const coverMedium = hit.album?.cover_medium || slot.album_cover_medium || "";
      let coverDataUri = null;

      if (coverXl || coverMedium) {
        try {
          const imgController = new AbortController();
          const imgTimer = setTimeout(() => imgController.abort(), 8000);
          const imgRes = await fetch(coverMedium || coverXl, {
            signal: imgController.signal,
          });
          clearTimeout(imgTimer);
          if (imgRes.ok) {
            const imgBuf = Buffer.from(await imgRes.arrayBuffer());
            if (imgBuf.byteLength > 1000) {
              const mime = imgRes.headers.get("content-type") || "image/jpeg";
              coverDataUri = `data:${mime};base64,${imgBuf.toString("base64")}`;
            }
          }
        } catch {
          // Non-fatal
        }
      }

      return {
        matchedTitle: hit.title || slot.track_title,
        matchedArtist: hit.artist?.name || slot.artist,
        streamUrl: hit.link || slot.stream_url,
        coverXl,
        coverMedium,
        coverDataUri,
        bytes: mp3Buf.byteLength,
      };
    } catch {
      // Try fallback endpoint
    }
  }

  return null;
}

/**
 * Optionally downloads and caches real concert stock MP4 clips from Pexels / Pixabay
 * into data/runtime/stock/ when PEXELS_API_KEY or PIXABAY_API_KEY is configured.
 */
async function fetchStockConcertVideosIfConfigured() {
  if (process.env.ENCORECUT_OFFLINE === "1") return [];
  fs.mkdirSync(STOCK_CACHE_DIR, { recursive: true });

  const queries = [
    "music festival crowd",
    "concert stage lights",
    "nightclub dj laser",
  ];
  const downloaded = [];

  async function cacheUrl(url, dest) {
    if (fs.existsSync(dest) && fs.statSync(dest).size > 50_000) return true;
    try {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 20_000);
      const r = await fetch(url, { signal: c.signal });
      clearTimeout(t);
      if (!r.ok) return false;
      const b = Buffer.from(await r.arrayBuffer());
      if (b.byteLength < 50_000) return false;
      const tmp = `${dest}.${crypto.randomBytes(3).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, b);
      fs.renameSync(tmp, dest);
      return true;
    } catch {
      return false;
    }
  }

  if (process.env.PEXELS_API_KEY?.trim()) {
    const key = process.env.PEXELS_API_KEY.trim();
    for (const q of queries) {
      const urls = [
        `https://api.pexels.com/v1/videos/search?query=${encodeURIComponent(q)}&orientation=portrait&per_page=5`,
        `https://api.pexels.com/v1/videos/search?query=${encodeURIComponent(q)}&per_page=5`,
      ];
      let got = false;
      for (const u of urls) {
        if (got) break;
        try {
          const r = await fetch(u, { headers: { Authorization: key } });
          if (!r.ok) continue;
          const j = await r.json();
          for (const v of j.videos || []) {
            const file = (v.video_files || []).find(
              (f) => f.file_type === "video/mp4" && f.link
            );
            if (!file) continue;
            const dest = path.join(STOCK_CACHE_DIR, `pexels-${v.id}.mp4`);
            if (await cacheUrl(file.link, dest)) {
              downloaded.push(dest);
              got = true;
              break;
            }
          }
        } catch {
          // Continue
        }
      }
    }
  } else if (process.env.PIXABAY_API_KEY?.trim()) {
    const key = process.env.PIXABAY_API_KEY.trim();
    for (const q of queries) {
      try {
        const u = `https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&per_page=5`;
        const r = await fetch(u);
        if (!r.ok) continue;
        const j = await r.json();
        for (const hit of j.hits || []) {
          const link = hit.videos?.medium?.url || hit.videos?.large?.url;
          if (!link) continue;
          const dest = path.join(STOCK_CACHE_DIR, `pixabay-${hit.id}.mp4`);
          if (await cacheUrl(link, dest)) {
            downloaded.push(dest);
            break;
          }
        }
      } catch {
        // Continue
      }
    }
  }

  if (downloaded.length > 0) return downloaded;

  return fs
    .readdirSync(STOCK_CACHE_DIR)
    .filter((f) => f.toLowerCase().endsWith(".mp4"))
    .sort((a, b) => a.localeCompare(b))
    .map((f) => path.join(STOCK_CACHE_DIR, f))
    .filter((p) => fs.statSync(p).size > 50_000);
}

function listCustomClips() {
  if (!fs.existsSync(CUSTOM_CLIPS_DIR)) return [];
  return fs
    .readdirSync(CUSTOM_CLIPS_DIR)
    .filter((f) => f.toLowerCase().endsWith(".mp4"))
    .sort((a, b) => a.localeCompare(b))
    .map((f) => path.join(CUSTOM_CLIPS_DIR, f))
    .filter((p) => fs.statSync(p).size > 20_000);
}

/**
 * Emergency offline-only fallback MP3 synthesizer.
 */
async function synthesizeOfflineFallbackMp3(ffmpeg, outPath, idx) {
  const presets = [
    "0.22*sin(2*PI*220*t)*exp(-1.2*mod(t,1.935))+0.42*sin(2*PI*(52+90*exp(-28*mod(t,0.4838)))*mod(t,0.4838))*exp(-14*mod(t,0.4838))",
    "0.20*sin(2*PI*261.63*t)+0.44*sin(2*PI*(55+110*exp(-30*mod(t,0.46875)))*mod(t,0.46875))*exp(-15*mod(t,0.46875))",
    "0.28*sin(2*PI*146.83*t)*exp(-2.5*mod(t,0.8))+0.46*sin(2*PI*(48+120*exp(-34*mod(t,0.4)))*mod(t,0.4))*exp(-12*mod(t,0.4))",
  ];
  const expr = presets[idx % presets.length];
  await runFfmpeg(ffmpeg, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `aevalsrc='${expr}|${expr}':s=48000:d=30`,
    "-af",
    "highpass=f=32,alimiter=limit=0.92",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "192k",
    outPath,
  ]);
}

/**
 * Renders 4 genuinely distinct concert camera-angle scenes (780x1380) per stage slot:
 *   Scene 1: Wide Festival Arena & Towering Stage Truss / Horizon Lights
 *   Scene 2: Low-Angle Pulsing Festival Crowd Pit & Phone Bokeh / Confetti Energy
 *   Scene 3: Close-Up Stage LED Jumbotron (artist/track + embedded cover inside LED monitor) & Sponsor Fascia
 *   Scene 4: High-Energy Drop Zoom & Twin Pyro Flame Finale
 */
async function renderFourConcertScenes(spec, coverDataUri, fonts, tempDir) {
  const paths = [];

  // SCENE 1: Wide Festival Arena Horizon & Overhead Truss Rig
  const scene1Path = path.join(tempDir, `${spec.slotId}-scene1-wide.png`);
  await renderPng(
    {
      type: "div",
      props: {
        style: {
          width: "780px",
          height: "1380px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundImage: `linear-gradient(180deg, #030408 0%, ${spec.skyTint} 38%, #0E1019 68%, #050609 100%)`,
          fontFamily: "Space Grotesk",
          position: "relative",
          overflow: "hidden",
        },
        children: [
          // Wide overhead truss lights
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                paddingTop: "42px",
                gap: "18px",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      justifyContent: "space-between",
                      width: "700px",
                      padding: "10px 24px",
                      borderTop: "4px solid #2A303E",
                      borderBottom: "2px solid #2A303E",
                      backgroundColor: "rgba(5,6,9,0.7)",
                    },
                    children: Array.from({ length: 7 }).map((_, i) => ({
                      type: "div",
                      key: `rig-${i}`,
                      props: {
                        style: {
                          width: "26px",
                          height: "26px",
                          borderRadius: "13px",
                          backgroundColor: i % 2 === 0 ? spec.accent : "#FFFFFF",
                          border: `4px solid ${i % 2 === 0 ? "#D4FF00" : "#00E5FF"}`,
                        },
                      },
                    })),
                  },
                },
                {
                  type: "div",
                  props: {
                    style: {
                      color: "#D8E0EE",
                      fontSize: "18px",
                      fontWeight: 700,
                      letterSpacing: "0.24em",
                    },
                    children: `${spec.stageBanner} • WIDE CAM 01`,
                  },
                },
              ],
            },
          },
          // Distant wide stage silhouette + dual side towers
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "18px",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      alignItems: "flex-end",
                      justifyContent: "center",
                      gap: "16px",
                      width: "700px",
                    },
                    children: [
                      {
                        type: "div",
                        props: {
                          style: {
                            width: "96px",
                            height: "260px",
                            backgroundColor: "#0B0D13",
                            border: `2px solid ${spec.accent}`,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: spec.accent,
                            fontSize: "18px",
                            fontWeight: 700,
                          },
                          children: "PA L",
                        },
                      },
                      {
                        type: "div",
                        props: {
                          style: {
                            flex: 1,
                            height: "220px",
                            backgroundImage: `radial-gradient(circle at 50% 60%, ${spec.stageGlow} 0%, #090B10 85%)`,
                            border: "2px solid #2C3344",
                            borderRadius: "8px",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: "8px",
                          },
                          children: [
                            {
                              type: "div",
                              props: {
                                style: {
                                  color: "#FFFFFF",
                                  fontSize: "44px",
                                  fontWeight: 700,
                                  letterSpacing: "0.08em",
                                },
                                children: spec.artist.toUpperCase(),
                              },
                            },
                            {
                              type: "div",
                              props: {
                                style: {
                                  color: "#D4FF00",
                                  fontSize: "20px",
                                  fontWeight: 700,
                                  letterSpacing: "0.2em",
                                },
                                children: "MAIN LIVE ARENA",
                              },
                            },
                          ],
                        },
                      },
                      {
                        type: "div",
                        props: {
                          style: {
                            width: "96px",
                            height: "260px",
                            backgroundColor: "#0B0D13",
                            border: `2px solid ${spec.accent}`,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: spec.accent,
                            fontSize: "18px",
                            fontWeight: 700,
                          },
                          children: "PA R",
                        },
                      },
                    ],
                  },
                },
                // Wide sponsor ribbon
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      width: "700px",
                      gap: "10px",
                    },
                    children: spec.sponsors.map((sp) => ({
                      type: "div",
                      key: `s1-${sp.name}`,
                      props: {
                        style: {
                          flex: 1,
                          display: "flex",
                          justifyContent: "center",
                          backgroundColor: sp.bg,
                          color: sp.fg,
                          padding: "10px 8px",
                          borderRadius: "6px",
                          fontSize: "18px",
                          fontWeight: 700,
                        },
                        children: sp.name.toUpperCase(),
                      },
                    })),
                  },
                },
              ],
            },
          },
          // Deep wide horizon crowd field
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-end",
                height: "360px",
                padding: "0 12px",
                backgroundImage:
                  "linear-gradient(180deg, rgba(4,5,8,0) 0%, #050609 65%)",
              },
              children: Array.from({ length: 24 }).map((_, i) => ({
                type: "div",
                key: `wcr-${i}`,
                props: {
                  style: {
                    width: "26px",
                    height: `${70 + ((i * 41) % 130)}px`,
                    backgroundColor: i % 2 === 0 ? "#090B10" : "#111520",
                    borderTop:
                      i % 5 === 0
                        ? `3px solid ${spec.accent}`
                        : "1px solid rgba(255,255,255,0.14)",
                    borderTopLeftRadius: "14px",
                    borderTopRightRadius: "14px",
                  },
                },
              })),
            },
          },
        ],
      },
    },
    780,
    1380,
    fonts,
    scene1Path
  );
  paths.push(scene1Path);

  // SCENE 2: Low-Angle Pulsing Festival Crowd Pit & Strobe/Confetti Energy
  const scene2Path = path.join(tempDir, `${spec.slotId}-scene2-crowd.png`);
  const confetti = [
    { x: 90, y: 240, w: 18, h: 10, c: "#D4FF00" },
    { x: 240, y: 310, w: 14, h: 14, c: spec.accent },
    { x: 420, y: 210, w: 20, h: 9, c: "#00E5FF" },
    { x: 610, y: 290, w: 16, h: 12, c: "#FFFFFF" },
    { x: 160, y: 470, w: 16, h: 10, c: "#FF5500" },
    { x: 340, y: 520, w: 14, h: 14, c: "#D4FF00" },
    { x: 540, y: 440, w: 22, h: 9, c: "#FFFFFF" },
    { x: 680, y: 510, w: 15, h: 11, c: "#00E5FF" },
    { x: 110, y: 690, w: 18, h: 10, c: "#D4FF00" },
    { x: 470, y: 660, w: 16, h: 12, c: spec.accent },
  ];
  await renderPng(
    {
      type: "div",
      props: {
        style: {
          width: "780px",
          height: "1380px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "flex-end",
          backgroundImage: `radial-gradient(circle at 50% 22%, ${spec.stageGlow} 0%, #140A12 40%, #07080C 78%, #030406 100%)`,
          fontFamily: "Space Grotesk",
          position: "relative",
          overflow: "hidden",
        },
        children: [
          // Overhead burst of stadium spotlights
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                top: "52px",
                left: "60px",
                right: "60px",
                display: "flex",
                justifyContent: "space-between",
              },
              children: [0, 1, 2, 3].map((i) => ({
                type: "div",
                key: `spot2-${i}`,
                props: {
                  style: {
                    width: "48px",
                    height: "48px",
                    borderRadius: "24px",
                    backgroundColor: "#FFFFFF",
                    border: `8px solid ${i % 2 === 0 ? spec.accent : "#00E5FF"}`,
                  },
                },
              })),
            },
          },
          // Confetti & Pyro Sparks floating above crowd
          ...confetti.map((p, idx) => ({
            type: "div",
            key: `cf-${idx}`,
            props: {
              style: {
                position: "absolute",
                left: `${p.x}px`,
                top: `${p.y}px`,
                width: `${p.w}px`,
                height: `${p.h}px`,
                borderRadius: "3px",
                backgroundColor: p.c,
              },
            },
          })),
          // Midground stage banner glow
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                top: "540px",
                left: "48px",
                width: "684px",
                display: "flex",
                justifyContent: "space-between",
                gap: "12px",
                opacity: 0.92,
              },
              children: spec.sponsors.map((sp) => ({
                type: "div",
                key: `s2-${sp.name}`,
                props: {
                  style: {
                    flex: 1,
                    display: "flex",
                    justifyContent: "center",
                    backgroundColor: sp.bg,
                    color: sp.fg,
                    padding: "14px 8px",
                    borderRadius: "8px",
                    border: "2px solid rgba(255,255,255,0.28)",
                    fontSize: "20px",
                    fontWeight: 700,
                  },
                  children: sp.name.toUpperCase(),
                },
              })),
            },
          },
          // Large close-up foreground silhouettes of fans with raised hands & glowing phones
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-end",
                height: "610px",
                padding: "0 10px",
                position: "relative",
              },
              children: Array.from({ length: 11 }).map((_, i) => ({
                type: "div",
                key: `pit-${i}`,
                props: {
                  style: {
                    width: "62px",
                    height: `${240 + ((i * 83) % 260)}px`,
                    backgroundColor: i % 2 === 0 ? "#06070B" : "#0D1018",
                    borderTop:
                      i % 3 === 0
                        ? `4px solid ${spec.accent}`
                        : "3px solid rgba(212,255,0,0.45)",
                    borderTopLeftRadius: "32px",
                    borderTopRightRadius: "32px",
                    display: "flex",
                    justifyContent: "center",
                    paddingTop: "18px",
                  },
                  children:
                    i % 2 === 1
                      ? [
                          {
                            type: "div",
                            props: {
                              style: {
                                width: "24px",
                                height: "40px",
                                borderRadius: "4px",
                                backgroundColor: "#E8F6FF",
                                border: "3px solid #00E5FF",
                              },
                            },
                          },
                        ]
                      : [],
                },
              })),
            },
          },
        ],
      },
    },
    780,
    1380,
    fonts,
    scene2Path
  );
  paths.push(scene2Path);

  // SCENE 3: Close-Up Stage LED Jumbotron (embedded album cover strictly inside LED monitor) & Sponsor Fascia
  const scene3Path = path.join(tempDir, `${spec.slotId}-scene3-led.png`);
  await renderPng(
    {
      type: "div",
      props: {
        style: {
          width: "780px",
          height: "1380px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundImage: `radial-gradient(circle at 50% 42%, ${spec.stageGlow} 0%, ${spec.skyTint} 50%, #050609 92%)`,
          fontFamily: "Space Grotesk",
          position: "relative",
          overflow: "hidden",
        },
        children: [
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                paddingTop: "48px",
                gap: "124px",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: {
                      backgroundColor: "rgba(5, 6, 9, 0.9)",
                      border: `2px solid ${spec.accent}`,
                      borderRadius: "8px",
                      padding: "8px 20px",
                      color: "#FFFFFF",
                      fontSize: "19px",
                      fontWeight: 700,
                      letterSpacing: "0.14em",
                    },
                    children: `${spec.stageBanner} • STAGE LED CAM`,
                  },
                },
                // Stage LED Jumbotron Frame (album cover strictly inside monitor bezel)
                {
                  type: "div",
                  props: {
                    style: {
                      width: "676px",
                      height: "368px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "24px 28px",
                      backgroundImage: `linear-gradient(135deg, rgba(7, 9, 13, 0.94) 0%, ${spec.beamTint} 55%, rgba(7, 9, 13, 0.94) 100%)`,
                      border: `3px solid ${spec.accent}`,
                      borderRadius: "14px",
                      gap: "24px",
                    },
                    children: [
                      ...(coverDataUri
                        ? [
                            {
                              type: "img",
                              props: {
                                src: coverDataUri,
                                width: 228,
                                height: 228,
                                style: {
                                  width: "228px",
                                  height: "228px",
                                  borderRadius: "10px",
                                  border: "3px solid rgba(255,255,255,0.3)",
                                  objectFit: "cover",
                                },
                              },
                            },
                          ]
                        : []),
                      {
                        type: "div",
                        props: {
                          style: {
                            flex: 1,
                            display: "flex",
                            flexDirection: "column",
                            gap: "10px",
                          },
                          children: [
                            {
                              type: "div",
                              props: {
                                style: {
                                  color: spec.accent,
                                  fontSize: "17px",
                                  fontWeight: 700,
                                  letterSpacing: "0.18em",
                                },
                                children: "LIVE // STAGE JUMBOTRON",
                              },
                            },
                            {
                              type: "div",
                              props: {
                                style: {
                                  color: "#FFFFFF",
                                  fontSize: "46px",
                                  fontWeight: 700,
                                  lineHeight: "1.05",
                                },
                                children: spec.artist.toUpperCase(),
                              },
                            },
                            {
                              type: "div",
                              props: {
                                style: {
                                  color: "#D4FF00",
                                  fontSize: "26px",
                                  fontWeight: 700,
                                },
                                children: spec.track.toUpperCase(),
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
          // Crisp Glowing Sponsor Fascia LED Panels
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "12px",
                padding: "0 44px",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      width: "676px",
                      gap: "12px",
                    },
                    children: spec.sponsors.map((sp) => ({
                      type: "div",
                      key: `s3-${sp.name}`,
                      props: {
                        style: {
                          flex: 1,
                          display: "flex",
                          justifyContent: "center",
                          backgroundColor: sp.bg,
                          color: sp.fg,
                          border: "2px solid rgba(255,255,255,0.3)",
                          borderRadius: "8px",
                          padding: "18px 10px",
                          fontSize: "22px",
                          fontWeight: 700,
                        },
                        children: sp.name.toUpperCase(),
                      },
                    })),
                  },
                },
              ],
            },
          },
          // Lower crowd rim
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                justifyContent: "space-around",
                alignItems: "flex-end",
                height: "320px",
                padding: "0 16px",
                backgroundImage:
                  "linear-gradient(180deg, rgba(6,7,10,0) 0%, #040508 70%)",
              },
              children: Array.from({ length: 15 }).map((_, i) => ({
                type: "div",
                key: `s3c-${i}`,
                props: {
                  style: {
                    width: "40px",
                    height: `${90 + ((i * 47) % 110)}px`,
                    backgroundColor: "#0B0D12",
                    borderTop: `2px solid ${spec.accent}`,
                    borderTopLeftRadius: "20px",
                    borderTopRightRadius: "20px",
                  },
                },
              })),
            },
          },
        ],
      },
    },
    780,
    1380,
    fonts,
    scene3Path
  );
  paths.push(scene3Path);

  // SCENE 4: High-Energy Drop Zoom & Twin Pyro Flame Finale
  const scene4Path = path.join(tempDir, `${spec.slotId}-scene4-pyro.png`);
  await renderPng(
    {
      type: "div",
      props: {
        style: {
          width: "780px",
          height: "1380px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundImage:
            "radial-gradient(circle at 50% 56%, rgba(255, 85, 0, 0.56) 0%, rgba(212, 255, 0, 0.16) 34%, #1A0A06 62%, #050609 94%)",
          fontFamily: "Space Grotesk",
          position: "relative",
          overflow: "hidden",
        },
        children: [
          // Twin Pyro Flame Plumes on Left & Right Stage Wings
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                left: "44px",
                top: "290px",
                width: "140px",
                height: "520px",
                borderRadius: "70px",
                backgroundImage:
                  "linear-gradient(180deg, rgba(255,230,120,0.92) 0%, rgba(255,85,0,0.85) 55%, rgba(255,46,84,0.12) 100%)",
              },
            },
          },
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                right: "44px",
                top: "290px",
                width: "140px",
                height: "520px",
                borderRadius: "70px",
                backgroundImage:
                  "linear-gradient(180deg, rgba(255,230,120,0.92) 0%, rgba(255,85,0,0.85) 55%, rgba(255,46,84,0.12) 100%)",
              },
            },
          },
          // Top drop flash header
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                justifyContent: "center",
                paddingTop: "48px",
                position: "relative",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: {
                      backgroundColor: "rgba(7,8,10,0.85)",
                      border: "2px solid #D4FF00",
                      borderRadius: "8px",
                      padding: "8px 22px",
                      color: "#D4FF00",
                      fontSize: "20px",
                      fontWeight: 700,
                      letterSpacing: "0.2em",
                    },
                    children: "PYRO DROP CAM • 150K HANDS UP",
                  },
                },
              ],
            },
          },
          // Center fiery drop stage silhouette + giant artist monogram + sponsor barricade
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "24px",
                position: "relative",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      backgroundColor: "rgba(7,8,10,0.72)",
                      border: "3px solid #FF5500",
                      borderRadius: "14px",
                      padding: "28px 42px",
                      gap: "8px",
                    },
                    children: [
                      {
                        type: "div",
                        props: {
                          style: {
                            color: "#FFFFFF",
                            fontSize: "52px",
                            fontWeight: 700,
                            letterSpacing: "0.06em",
                          },
                          children: spec.artist.toUpperCase(),
                        },
                      },
                      {
                        type: "div",
                        props: {
                          style: {
                            color: "#FF5500",
                            fontSize: "28px",
                            fontWeight: 700,
                            letterSpacing: "0.14em",
                          },
                          children: `${spec.track.toUpperCase()} • LIVE DROP`,
                        },
                      },
                    ],
                  },
                },
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      width: "680px",
                      gap: "12px",
                    },
                    children: spec.sponsors.map((sp) => ({
                      type: "div",
                      key: `s4-${sp.name}`,
                      props: {
                        style: {
                          flex: 1,
                          display: "flex",
                          justifyContent: "center",
                          backgroundColor: sp.bg,
                          color: sp.fg,
                          border: "2px solid rgba(255,255,255,0.35)",
                          borderRadius: "8px",
                          padding: "16px 10px",
                          fontSize: "21px",
                          fontWeight: 700,
                        },
                        children: sp.name.toUpperCase(),
                      },
                    })),
                  },
                },
              ],
            },
          },
          // High-energy backlit crowd jump wave
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-end",
                height: "370px",
                padding: "0 12px",
                position: "relative",
              },
              children: Array.from({ length: 16 }).map((_, i) => ({
                type: "div",
                key: `s4c-${i}`,
                props: {
                  style: {
                    width: "40px",
                    height: `${130 + ((i * 59) % 170)}px`,
                    backgroundColor: "#06070A",
                    borderTop: "4px solid #FF5500",
                    borderTopLeftRadius: "20px",
                    borderTopRightRadius: "20px",
                  },
                },
              })),
            },
          },
        ],
      },
    },
    780,
    1380,
    fonts,
    scene4Path
  );
  paths.push(scene4Path);

  return paths;
}

async function renderBadgeOverlay(slot, stageTag, fonts, outputPath) {
  const node = {
    type: "div",
    props: {
      style: {
        width: "1080px",
        height: "1920px",
        display: "flex",
        backgroundColor: "transparent",
        fontFamily: "Space Grotesk",
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              position: "absolute",
              left: "80px",
              top: "176px",
              display: "flex",
              alignItems: "center",
              gap: "16px",
              backgroundImage:
                "linear-gradient(155deg, rgba(255,255,255,0.14) 0%, rgba(14,19,30,0.78) 46%, rgba(7,9,14,0.88) 100%)",
              borderTop: "2px solid rgba(255, 255, 255, 0.36)",
              borderLeft: "1.5px solid rgba(255, 255, 255, 0.18)",
              borderRight: "1.5px solid rgba(255, 255, 255, 0.14)",
              borderBottom: "1.5px solid rgba(255, 255, 255, 0.10)",
              borderRadius: "22px",
              padding: "14px 24px",
            },
            children: [
              {
                type: "div",
                props: {
                  style: {
                    width: "13px",
                    height: "13px",
                    borderRadius: "999px",
                    backgroundColor: "#D9FF00",
                  },
                },
              },
              {
                type: "div",
                props: {
                  style: { display: "flex", flexDirection: "column", gap: "4px" },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: {
                          color: "#F7F8FC",
                          fontSize: "26px",
                          fontWeight: 700,
                          letterSpacing: "-0.01em",
                        },
                        children: `${slot.artist.toUpperCase()} • ${slot.track_title.toUpperCase()}`,
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          alignItems: "center",
                          gap: "12px",
                          color: "#98A2B3",
                          fontSize: "17px",
                          fontWeight: 700,
                          fontFamily: "JetBrains Mono",
                          letterSpacing: "0.08em",
                        },
                        children: [
                          {
                            type: "span",
                            props: { children: `${stageTag} • ENCORECUT` },
                          },
                          {
                            type: "span",
                            props: {
                              style: {
                                backgroundColor: "rgba(217, 255, 0, 0.16)",
                                border: "1px solid #D9FF00",
                                color: "#D9FF00",
                                padding: "3px 12px",
                                borderRadius: "999px",
                                fontSize: "14px",
                                fontWeight: 700,
                              },
                              children: "STUDIO SYNCED",
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  };
  await renderPng(node, 1080, 1920, fonts, outputPath);
}

async function renderCaptionOverlay(caption, accentColor, fonts, outputPath) {
  const words = caption.text.trim().toUpperCase().split(/\s+/);
  const hl = (caption.highlight_word || "").toUpperCase();
  const node = {
    type: "div",
    props: {
      style: {
        width: "1080px",
        height: "1920px",
        display: "flex",
        backgroundColor: "transparent",
        fontFamily: "Space Grotesk",
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              position: "absolute",
              left: "76px",
              top: "1355px",
              width: "856px",
              display: "flex",
              alignItems: "center",
              gap: "18px",
              backgroundImage:
                "linear-gradient(155deg, rgba(255,255,255,0.13) 0%, rgba(13,18,29,0.80) 48%, rgba(7,9,14,0.90) 100%)",
              borderTop: "2px solid rgba(255, 255, 255, 0.34)",
              borderLeft: "1.5px solid rgba(255, 255, 255, 0.16)",
              borderRight: "1.5px solid rgba(255, 255, 255, 0.14)",
              borderBottom: "1.5px solid rgba(255, 255, 255, 0.10)",
              borderRadius: "24px",
              padding: "18px 28px",
            },
            children: [
              {
                type: "div",
                props: {
                  style: {
                    width: "6px",
                    height: "52px",
                    borderRadius: "999px",
                    backgroundColor: accentColor,
                  },
                },
              },
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    width: "770px",
                  },
                  children: words.map((w, idx) => ({
                    type: "span",
                    key: `w-${idx}`,
                    props: {
                      style: {
                        color:
                          hl && w.replace(/[^A-Z0-9]/g, "") === hl
                            ? accentColor
                            : "#F7F8FC",
                        fontSize: "38px",
                        fontWeight: 700,
                        letterSpacing: "-0.01em",
                        marginRight: "14px",
                        lineHeight: "1.18",
                      },
                      children: w,
                    },
                  })),
                },
              },
            ],
          },
        },
      ],
    },
  };
  await renderPng(node, 1080, 1920, fonts, outputPath);
}

async function main() {
  if (IF_NEEDED && fs.existsSync(SEED_FLAG)) {
    const required = [
      path.join(PREVIEWS_DIR, "the-motans.mp3"),
      path.join(PREVIEWS_DIR, "inna.mp3"),
      path.join(PREVIEWS_DIR, "lil-uzi-vert.mp3"),
      path.join(PREVIEWS_DIR, "swae-lee.mp3"),
      path.join(RAW_DIR, "the-motans-raw.mp4"),
      path.join(RAW_DIR, "inna-raw.mp4"),
      path.join(RAW_DIR, "lil-uzi-vert-raw.mp4"),
      path.join(RUNTIME_DIR, "jobs.json"),
    ];
    if (required.every((p) => fs.existsSync(p))) {
      console.log("[EncoreCut Seed] Seeded demo media already present.");
      return;
    }
  }

  console.log(
    "[EncoreCut Seed] Fetching real 30s Deezer studio previews & building multi-cut concert reels..."
  );
  const ffmpeg = resolveFfmpeg();
  const fonts = loadFonts();

  for (const dir of [
    PREVIEWS_DIR,
    RAW_DIR,
    CUSTOM_CLIPS_DIR,
    STOCK_CACHE_DIR,
    RUNTIME_RAW_DIR,
    RUNTIME_REELS_DIR,
    RUNTIME_PREVIEWS_DIR,
    RUNTIME_SUPERCUTS_DIR,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const timetable = JSON.parse(fs.readFileSync(TIMETABLE_PATH, "utf-8"));
  const coverDataUriBySlot = new Map();

  // 1. Download real 30s studio MP3 previews + official album cover art via Deezer Public API
  for (let i = 0; i < timetable.slots.length; i++) {
    const slot = timetable.slots[i];
    const outMp3Path = path.join(PREVIEWS_DIR, slot.preview_filename);

    const deezer = await fetchDeezerPreviewAndArtwork(slot, outMp3Path);
    if (deezer) {
      if (deezer.coverXl) slot.album_cover_xl = deezer.coverXl;
      if (deezer.coverMedium) slot.album_cover_medium = deezer.coverMedium;
      if (deezer.streamUrl) slot.stream_url = deezer.streamUrl;
      if (deezer.coverDataUri) coverDataUriBySlot.set(slot.id, deezer.coverDataUri);
      console.log(
        `  ✓ Deezer 30s studio MP3 cached: public/seed/previews/${slot.preview_filename} (${Math.round(deezer.bytes / 1024)} KB — ${deezer.matchedArtist} - ${deezer.matchedTitle})`
      );
    } else {
      await synthesizeOfflineFallbackMp3(ffmpeg, outMp3Path, i);
      console.log(
        `  ! Offline fallback MP3 synthesized: public/seed/previews/${slot.preview_filename}`
      );
    }
  }

  fs.writeFileSync(TIMETABLE_PATH, JSON.stringify(timetable, null, 2), "utf-8");

  // 2. Check custom-concert-clips/ and optional Pexels/Pixabay stock footage
  const customClips = listCustomClips();
  const stockClips =
    customClips.length > 0 ? [] : await fetchStockConcertVideosIfConfigured();

  if (customClips.length > 0) {
    console.log(
      `  ✓ Found ${customClips.length} custom real concert clip(s) in custom-concert-clips/`
    );
  } else if (stockClips.length > 0) {
    console.log(
      `  ✓ Loaded ${stockClips.length} real stock concert clip(s) from data/runtime/stock/`
    );
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "encorecut-seed-"));

  try {
    const slotMap = new Map(timetable.slots.map((s) => [s.id, s]));
    const stageMap = new Map(timetable.stages.map((s) => [s.stage_qr, s]));

    const rawSpecs = [
      {
        slotId: "slot_the_motans_main",
        rawFilename: "the-motans-raw.mp4",
        previewFilename: "the-motans.mp3",
        artist: slotMap.get("slot_the_motans_main").artist,
        track: slotMap.get("slot_the_motans_main").track_title,
        stageBanner: "MAIN STAGE • LIVE SET",
        accent: "#FF5500",
        skyTint: "#1F0F0A",
        stageGlow: "rgba(255, 85, 0, 0.44)",
        beamTint: "rgba(212, 255, 0, 0.22)",
        sponsors: [
          { name: "Coca-Cola", bg: "#C8102E", fg: "#FFFFFF" },
          { name: "Banca Transilvania", bg: "#FFD100", fg: "#0A0C10" },
          { name: "Ursus", bg: "#1B3B2B", fg: "#F5D061" },
        ],
        laserColor: "0xFF5500@0.34",
        spotColor: "0xD4FF00@0.22",
      },
      {
        slotId: "slot_inna_arena",
        rawFilename: "inna-raw.mp4",
        previewFilename: "inna.mp3",
        artist: slotMap.get("slot_inna_arena").artist,
        track: slotMap.get("slot_inna_arena").track_title,
        stageBanner: "ARENA STAGE • LIVE SET",
        accent: "#00E5FF",
        skyTint: "#071924",
        stageGlow: "rgba(0, 229, 255, 0.40)",
        beamTint: "rgba(0, 229, 255, 0.24)",
        sponsors: [
          { name: "eMAG", bg: "#005EB8", fg: "#FFFFFF" },
          { name: "Coca-Cola", bg: "#C8102E", fg: "#FFFFFF" },
          { name: "Bumbu", bg: "#2B1B12", fg: "#F2C14E" },
        ],
        laserColor: "0x00E5FF@0.34",
        spotColor: "0xFF5500@0.20",
      },
      {
        slotId: "slot_lil_uzi_side",
        rawFilename: "lil-uzi-vert-raw.mp4",
        previewFilename: "lil-uzi-vert.mp3",
        artist: slotMap.get("slot_lil_uzi_side").artist,
        track: slotMap.get("slot_lil_uzi_side").track_title,
        stageBanner: "SIDE STAGE • LIVE SET",
        accent: "#D4FF00",
        skyTint: "#1B1907",
        stageGlow: "rgba(212, 255, 0, 0.36)",
        beamTint: "rgba(255, 85, 0, 0.26)",
        sponsors: [
          { name: "Bumbu", bg: "#2B1B12", fg: "#F2C14E" },
          { name: "Ursus", bg: "#1B3B2B", fg: "#F5D061" },
          { name: "Banca Transilvania", bg: "#FFD100", fg: "#0A0C10" },
        ],
        laserColor: "0xD4FF00@0.32",
        spotColor: "0xFF5500@0.24",
      },
    ];

    // 3. Build 3 distinct 14s multi-cut raw concert MP4s in public/seed/raw/
    for (let idx = 0; idx < rawSpecs.length; idx++) {
      const spec = rawSpecs[idx];
      const rawOutPath = path.join(RAW_DIR, spec.rawFilename);
      const previewPath = path.join(PREVIEWS_DIR, spec.previewFilename);

      const externalPool = customClips.length > 0 ? customClips : stockClips;

      // Authentic distant-PA + crowd roar + MEMS smartphone mic clipping audio chain (+4.2s offset)
      const buildPhoneAudioChain = (aMusicIdx, aPinkIdx, aBrownIdx) =>
        [
          `[${aMusicIdx}:a]aresample=48000,highpass=f=240,lowpass=f=2600,equalizer=f=950:t=q:w=1.4:g=4,aecho=0.8:0.7:45|90:0.25|0.15,volume=1.9[pa_music]`,
          `[${aPinkIdx}:a]aresample=48000,highpass=f=260,lowpass=f=2400,volume='0.70+0.30*sin(2*PI*t/3.2)':eval=frame[crowd_cheer]`,
          `[${aBrownIdx}:a]aresample=48000,lowpass=f=170,volume=1.25[sub_rumble]`,
          `[pa_music][crowd_cheer][sub_rumble]amix=inputs=3:duration=first:normalize=0,acrusher=level_in=1.6:level_out=0.88:bits=8:mode=log:aa=1,alimiter=limit=0.96[aout]`,
        ].join(";");

      if (externalPool.length > 0) {
        // Real custom or stock concert footage stitched into a 14s multi-cut raw phone capture
        const chosen = [];
        for (let k = 0; k < Math.min(3, externalPool.length); k++) {
          chosen.push(externalPool[(idx + k) % externalPool.length]);
        }
        const segDur = Number((14 / chosen.length).toFixed(2));
        const args = ["-y"];
        const vFilters = [];
        const vLabels = [];

        for (let k = 0; k < chosen.length; k++) {
          args.push("-stream_loop", "-1", "-t", String(segDur), "-i", chosen[k]);
          vFilters.push(
            `[${k}:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=30,setpts=PTS-STARTPTS[ev${k}]`
          );
          vLabels.push(`[ev${k}]`);
        }

        const musicIdx = chosen.length;
        const pinkIdx = chosen.length + 1;
        const brownIdx = chosen.length + 2;

        args.push(
          "-ss",
          "4.2",
          "-t",
          "14",
          "-i",
          previewPath,
          "-f",
          "lavfi",
          "-t",
          "14",
          "-i",
          "anoisesrc=d=14:c=pink:r=48000:a=0.40",
          "-f",
          "lavfi",
          "-t",
          "14",
          "-i",
          "anoisesrc=d=14:c=brown:r=48000:a=0.45"
        );

        const concatFilter =
          chosen.length === 1
            ? `[ev0]copy[vout]`
            : `${vLabels.join("")}concat=n=${chosen.length}:v=1:a=0[vout]`;

        args.push(
          "-filter_complex",
          `${vFilters.join(";")};${concatFilter};${buildPhoneAudioChain(musicIdx, pinkIdx, brownIdx)}`,
          "-map",
          "[vout]",
          "-map",
          "[aout]",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "23",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          "-c:a",
          "aac",
          "-b:a",
          "128k",
          "-t",
          "14",
          rawOutPath
        );

        await runFfmpeg(ffmpeg, args);
        console.log(
          `  ✓ Real footage concert clip mixed (${chosen.length} cuts): public/seed/raw/${spec.rawFilename}`
        );
      } else {
        // Priority 4 (Zero-key default): 24fps beat-reactive animated concert motion-graphic scene
        // featuring custom artist performer + 21 parallax dancing crowd silhouettes + sweeping lasers + pyro
        // mixed with the real artist 30s studio MP3 (+4.2s offset) through distant-PA + crowd-roar audio chain
        await renderAnimatedConcertSceneMp4({
          ffmpegBin: ffmpeg,
          artist: spec.artist,
          trackTitle: spec.track,
          stageTag: spec.stageBanner,
          sponsors: spec.sponsors,
          durationSec: 14,
          outputPath: rawOutPath,
          width: 720,
          height: 1280,
          fps: 24,
          loopSeconds: 2,
          audioExtraInputs: [
            "-ss",
            "4.2",
            "-t",
            "14",
            "-i",
            previewPath,
            "-f",
            "lavfi",
            "-t",
            "14",
            "-i",
            "anoisesrc=d=14:c=pink:r=48000:a=0.40",
            "-f",
            "lavfi",
            "-t",
            "14",
            "-i",
            "anoisesrc=d=14:c=brown:r=48000:a=0.45",
          ],
          audioFilterArgs: buildPhoneAudioChain(3, 4, 5),
          audioMap: "[aout]",
        });
        console.log(
          `  ✓ 24fps animated artist + dancing crowd capture rendered: public/seed/raw/${spec.rawFilename}`
        );
      }
    }

    // 4. Pre-render 3 real 1080x1920 9:16 reels via Satori + FFmpeg compositor
    const preRenderSpecs = [
      { slotId: "slot_the_motans_main", outName: "clip_seed_motans.mp4" },
      { slotId: "slot_inna_arena", outName: "clip_seed_inna.mp4" },
      { slotId: "slot_lil_uzi_side", outName: "clip_seed_uzi.mp4" },
    ];

    for (const item of preRenderSpecs) {
      const slot = slotMap.get(item.slotId);
      const stage = stageMap.get(slot.stage_qr);
      const rawPath = path.join(RAW_DIR, slot.sample_raw_filename);
      const previewPath = path.join(PREVIEWS_DIR, slot.preview_filename);
      const outPath = path.join(RUNTIME_REELS_DIR, item.outName);

      const badgePath = path.join(tempDir, `${item.slotId}-badge.png`);
      await renderBadgeOverlay(slot, stage.short_tag, fonts, badgePath);

      const capPaths = [];
      for (let i = 0; i < Math.min(4, slot.chorus_lyrics.length); i++) {
        const cap = slot.chorus_lyrics[i];
        const cp = path.join(tempDir, `${item.slotId}-cap-${i}.png`);
        await renderCaptionOverlay(
          cap,
          i % 2 === 0 ? "#D9FF00" : "#FF4D1C",
          fonts,
          cp
        );
        capPaths.push({ path: cp, start: cap.start_sec, end: cap.end_sec });
      }

      const args = [
        "-y",
        "-ss",
        "0.6",
        "-t",
        "12.6",
        "-i",
        rawPath,
        "-stream_loop",
        "-1",
        "-ss",
        "4.2",
        "-t",
        "12.6",
        "-i",
        previewPath,
        "-i",
        badgePath,
      ];
      for (const c of capPaths) args.push("-i", c.path);

      const fParts = [
        "[0:v]scale=1136:2020:force_original_aspect_ratio=increase,crop=1080:1920:x='28+14*sin(t*0.95)+5*cos(t*3.1)':y='50+16*cos(t*0.8)+5*sin(t*2.6)',setsar=1,fps=24,eq=contrast=1.06:saturation=1.12[vbase]",
        "[vbase][2:v]overlay=0:0[v0]",
      ];
      let prev = "v0";
      for (let i = 0; i < capPaths.length; i++) {
        const next = `v${i + 1}`;
        fParts.push(
          `[${prev}][${3 + i}:v]overlay=0:0:enable='between(t,${capPaths[i].start},${capPaths[i].end})'[${next}]`
        );
        prev = next;
      }
      fParts.push(
        "[0:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.18[crowd]",
        "[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.0[studio]",
        "[crowd][studio]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]"
      );

      args.push(
        "-filter_complex",
        fParts.join(";"),
        "-map",
        `[${prev}]`,
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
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
        outPath
      );

      await runFfmpeg(ffmpeg, args);
      console.log(`  ✓ Pre-rendered 4-cut 9:16 reel: data/runtime/reels/${item.outName}`);
    }

    // 5. Populate 6 initial ClipJob records strictly matching the locked ClipJob contract
    const motans = slotMap.get("slot_the_motans_main");
    const inna = slotMap.get("slot_inna_arena");
    const uzi = slotMap.get("slot_lil_uzi_side");
    const swae = slotMap.get("slot_swae_lee_main");

    const nowMs = Date.now();
    const initialJobs = [
      {
        job_id: "clip_9f2a1",
        status: "completed",
        fan: {
          contact: "+40722419820",
          channel: "whatsapp",
          ugc_consent: true,
          stage_qr: "main_stage",
        },
        audio_match: {
          artist: motans.artist,
          track_title: motans.track_title,
          match_method: "acrcloud",
          confidence: 0.94,
          sync_offset_sec: 4.2,
          studio_preview_url: `/api/media/previews/${motans.preview_filename}`,
        },
        video_analysis: {
          peak_start_sec: 0.6,
          peak_end_sec: 13.2,
          viral_score: 95,
          brand_safe: true,
          detected_sponsors: [
            { brand: "Coca-Cola", visible_sec: 6.4, confidence: 0.92 },
            { brand: "Banca Transilvania", visible_sec: 4.8, confidence: 0.87 },
            { brand: "Ursus", visible_sec: 3.2, confidence: 0.84 },
          ],
        },
        outputs: {
          raw_video_url: "/api/media/raw/the-motans-raw.mp4",
          rendered_reel_url: "/api/media/reels/clip_seed_motans.mp4",
          artist_approval: "auto_approved",
          compute_cost_usd: 0.024,
        },
        meta: {
          created_at: new Date(nowMs - 4 * 60_000).toISOString(),
          updated_at: new Date(nowMs - 4 * 60_000).toISOString(),
          stage_label: "Main Stage",
          crowd_sentiment: "euphoric",
          kinetic_captions: motans.chorus_lyrics,
          stream_url: motans.stream_url,
          ticket_url: motans.ticket_url,
          album_cover_xl: motans.album_cover_xl,
          album_cover_medium: motans.album_cover_medium,
          duration_sec: 12.6,
          adapters: {
            audio: "timetable_fallback",
            video: "ffprobe_astats_fallback",
            preview: "deezer_live",
          },
        },
      },
      {
        job_id: "clip_7c4e2",
        status: "completed",
        fan: {
          contact: "elena.popescu@blacksea.ro",
          channel: "email",
          ugc_consent: true,
          stage_qr: "main_stage",
        },
        audio_match: {
          artist: motans.artist,
          track_title: motans.track_title,
          match_method: "deepgram_timetable_fallback",
          confidence: 0.89,
          sync_offset_sec: 4.2,
          studio_preview_url: `/api/media/previews/${motans.preview_filename}`,
        },
        video_analysis: {
          peak_start_sec: 0.8,
          peak_end_sec: 13.4,
          viral_score: 91,
          brand_safe: true,
          detected_sponsors: [
            { brand: "Coca-Cola", visible_sec: 5.8, confidence: 0.90 },
            { brand: "Ursus", visible_sec: 4.1, confidence: 0.85 },
          ],
        },
        outputs: {
          raw_video_url: "/api/media/raw/the-motans-raw.mp4",
          rendered_reel_url: "/api/media/reels/clip_seed_motans.mp4",
          artist_approval: "auto_approved",
          compute_cost_usd: 0.023,
        },
        meta: {
          created_at: new Date(nowMs - 9 * 60_000).toISOString(),
          updated_at: new Date(nowMs - 9 * 60_000).toISOString(),
          stage_label: "Main Stage",
          crowd_sentiment: "euphoric",
          kinetic_captions: motans.chorus_lyrics,
          stream_url: motans.stream_url,
          ticket_url: motans.ticket_url,
          album_cover_xl: motans.album_cover_xl,
          album_cover_medium: motans.album_cover_medium,
          duration_sec: 12.6,
        },
      },
      {
        job_id: "clip_4b8d9",
        status: "completed",
        fan: {
          contact: "+40744910332",
          channel: "whatsapp",
          ugc_consent: true,
          stage_qr: "arena_stage",
        },
        audio_match: {
          artist: inna.artist,
          track_title: inna.track_title,
          match_method: "acrcloud",
          confidence: 0.93,
          sync_offset_sec: 4.2,
          studio_preview_url: `/api/media/previews/${inna.preview_filename}`,
        },
        video_analysis: {
          peak_start_sec: 0.6,
          peak_end_sec: 13.2,
          viral_score: 93,
          brand_safe: true,
          detected_sponsors: [
            { brand: "eMAG", visible_sec: 6.2, confidence: 0.91 },
            { brand: "Coca-Cola", visible_sec: 4.5, confidence: 0.88 },
            { brand: "Bumbu", visible_sec: 3.4, confidence: 0.84 },
          ],
        },
        outputs: {
          raw_video_url: "/api/media/raw/inna-raw.mp4",
          rendered_reel_url: "/api/media/reels/clip_seed_inna.mp4",
          artist_approval: "auto_approved",
          compute_cost_usd: 0.025,
        },
        meta: {
          created_at: new Date(nowMs - 14 * 60_000).toISOString(),
          updated_at: new Date(nowMs - 14 * 60_000).toISOString(),
          stage_label: "Arena Stage",
          crowd_sentiment: "euphoric",
          kinetic_captions: inna.chorus_lyrics,
          stream_url: inna.stream_url,
          ticket_url: inna.ticket_url,
          album_cover_xl: inna.album_cover_xl,
          album_cover_medium: inna.album_cover_medium,
          duration_sec: 12.6,
        },
      },
      {
        job_id: "clip_3e1f7",
        status: "completed",
        fan: {
          contact: "+40731880214",
          channel: "sms",
          ugc_consent: true,
          stage_qr: "arena_stage",
        },
        audio_match: {
          artist: inna.artist,
          track_title: inna.track_title,
          match_method: "deepgram_timetable_fallback",
          confidence: 0.86,
          sync_offset_sec: 4.2,
          studio_preview_url: `/api/media/previews/${inna.preview_filename}`,
        },
        video_analysis: {
          peak_start_sec: 0.8,
          peak_end_sec: 13.4,
          viral_score: 88,
          brand_safe: true,
          detected_sponsors: [
            { brand: "eMAG", visible_sec: 5.5, confidence: 0.87 },
            { brand: "Bumbu", visible_sec: 3.9, confidence: 0.83 },
          ],
        },
        outputs: {
          raw_video_url: "/api/media/raw/inna-raw.mp4",
          rendered_reel_url: "/api/media/reels/clip_seed_inna.mp4",
          artist_approval: "auto_approved",
          compute_cost_usd: 0.024,
        },
        meta: {
          created_at: new Date(nowMs - 21 * 60_000).toISOString(),
          updated_at: new Date(nowMs - 21 * 60_000).toISOString(),
          stage_label: "Arena Stage",
          crowd_sentiment: "high_energy",
          kinetic_captions: inna.chorus_lyrics,
          stream_url: inna.stream_url,
          ticket_url: inna.ticket_url,
          album_cover_xl: inna.album_cover_xl,
          album_cover_medium: inna.album_cover_medium,
          duration_sec: 12.6,
        },
      },
      {
        job_id: "clip_8a5c3",
        status: "completed",
        fan: {
          contact: "matei.ionescu@constanta.ro",
          channel: "email",
          ugc_consent: true,
          stage_qr: "main_stage",
        },
        audio_match: {
          artist: swae.artist,
          track_title: swae.track_title,
          match_method: "deepgram_timetable_fallback",
          confidence: 0.84,
          sync_offset_sec: 4.2,
          studio_preview_url: `/api/media/previews/${swae.preview_filename}`,
        },
        video_analysis: {
          peak_start_sec: 0.6,
          peak_end_sec: 13.2,
          viral_score: 86,
          brand_safe: true,
          detected_sponsors: [
            { brand: "Coca-Cola", visible_sec: 5.5, confidence: 0.88 },
            { brand: "eMAG", visible_sec: 4.1, confidence: 0.84 },
          ],
        },
        outputs: {
          raw_video_url: "/api/media/raw/the-motans-raw.mp4",
          rendered_reel_url: "/api/media/reels/clip_seed_motans.mp4",
          artist_approval: "auto_approved",
          compute_cost_usd: 0.024,
        },
        meta: {
          created_at: new Date(nowMs - 28 * 60_000).toISOString(),
          updated_at: new Date(nowMs - 28 * 60_000).toISOString(),
          stage_label: "Main Stage",
          crowd_sentiment: "high_energy",
          kinetic_captions: swae.chorus_lyrics,
          stream_url: swae.stream_url,
          ticket_url: swae.ticket_url,
          album_cover_xl: swae.album_cover_xl,
          album_cover_medium: swae.album_cover_medium,
          duration_sec: 12.6,
        },
      },
      {
        job_id: "clip_5d0b6",
        status: "needs_review",
        fan: {
          contact: "+40755603911",
          channel: "whatsapp",
          ugc_consent: true,
          stage_qr: "side_stage",
        },
        audio_match: {
          artist: uzi.artist,
          track_title: uzi.track_title,
          match_method: "deepgram_timetable_fallback",
          confidence: 0.64,
          sync_offset_sec: 4.2,
          studio_preview_url: `/api/media/previews/${uzi.preview_filename}`,
        },
        video_analysis: {
          peak_start_sec: 0.6,
          peak_end_sec: 13.2,
          viral_score: 90,
          brand_safe: true,
          detected_sponsors: [
            { brand: "Bumbu", visible_sec: 6.1, confidence: 0.90 },
            { brand: "Ursus", visible_sec: 5.2, confidence: 0.85 },
            { brand: "Banca Transilvania", visible_sec: 3.1, confidence: 0.81 },
          ],
        },
        outputs: {
          raw_video_url: "/api/media/raw/lil-uzi-vert-raw.mp4",
          rendered_reel_url: "/api/media/reels/clip_seed_uzi.mp4",
          artist_approval: "pending_review",
          compute_cost_usd: 0.025,
        },
        meta: {
          created_at: new Date(nowMs - 34 * 60_000).toISOString(),
          updated_at: new Date(nowMs - 34 * 60_000).toISOString(),
          stage_label: "Side Stage",
          crowd_sentiment: "euphoric",
          kinetic_captions: uzi.chorus_lyrics,
          stream_url: uzi.stream_url,
          ticket_url: uzi.ticket_url,
          album_cover_xl: uzi.album_cover_xl,
          album_cover_medium: uzi.album_cover_medium,
          review_reason:
            "Audio confidence 64% < 70% • Lil Uzi Vert Manual Review Mode active",
          duration_sec: 12.6,
        },
      },
    ];

    fs.writeFileSync(
      path.join(RUNTIME_DIR, "jobs.json"),
      JSON.stringify(initialJobs, null, 2),
      "utf-8"
    );

    const artistSettings = timetable.slots.map((slot) => ({
      artist: slot.artist,
      manual_review_required: slot.manual_review_required,
      default_stage_qr: slot.stage_qr,
      updated_at: new Date().toISOString(),
    }));
    fs.writeFileSync(
      path.join(RUNTIME_DIR, "artist-settings.json"),
      JSON.stringify(artistSettings, null, 2),
      "utf-8"
    );

    if (!IF_NEEDED || !fs.existsSync(path.join(RUNTIME_DIR, "supercuts.json"))) {
      fs.writeFileSync(path.join(RUNTIME_DIR, "supercuts.json"), "[]", "utf-8");
    }

    fs.writeFileSync(SEED_FLAG, new Date().toISOString(), "utf-8");
    console.log(
      "[EncoreCut Seed] Complete: 4 real Deezer 30s studio MP3s, 3 dynamic 4-cut concert captures, 3 9:16 reels, 6 War Room jobs."
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[EncoreCut Seed] Failed:", err);
  process.exit(1);
});
