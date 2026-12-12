import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import { renderAnimatedConcertSceneMp4 } from "../src/lib/pipeline/concert-motion-core.mjs";
import { seedCommunitySocial } from "./seed-social.mjs";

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

// Write via tmp+rename (mirrors src/lib/store/local-store.ts writeJsonAtomic):
// a crash/ENOSPC mid-write otherwise leaves a truncated stage-timetable.json /
// jobs.json / preview MP3 behind, which passes every downstream size gate and
// breaks loadStageTimetable() for every API route until the next full re-seed.
function writeFileAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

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
      if (code === 0) resolve(stderr);
      else reject(new Error(`FFmpeg failed (${code}): ${stderr.slice(-700)}`));
    });
  });
}

function measureLoudnessDb(ffmpegBin, filePath) {
  try {
    const res = spawnSync(
      ffmpegBin,
      ["-hide_banner", "-i", filePath, "-af", "volumedetect", "-f", "null", "-"],
      { encoding: "utf-8", windowsHide: true, timeout: 10_000 }
    );
    const stderr = res.stderr || "";
    const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    return {
      meanDb: meanMatch ? Number(Number(meanMatch[1]).toFixed(1)) : undefined,
      peakDb: maxMatch ? Number(Number(maxMatch[1]).toFixed(1)) : undefined,
    };
  } catch {
    return { meanDb: undefined, peakDb: undefined };
  }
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
function normalizeForMatch(input) {
  return String(input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\s(feat\.?|ft\.?|featuring|with)\s.*$/g, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/^the\s+/, "")
    .trim();
}

function wordPrefixMatch(a, b) {
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}

/** Only accept a Deezer hit whose artist AND title really match the slot. */
function isMatchingDeezerHit(hit, slot, artistAlreadyFiltered = false) {
  const wantArtist = normalizeForMatch(slot.artist);
  const wantTitle = normalizeForMatch(slot.track_title);
  const gotArtist = normalizeForMatch(hit?.artist?.name);
  const gotTitles = [hit?.title_short, hit?.title]
    .filter(Boolean)
    .map(normalizeForMatch);
  const artistOk =
    gotArtist === wantArtist ||
    ` ${gotArtist} `.includes(` ${wantArtist} `) ||
    ` ${wantArtist} `.includes(` ${gotArtist} `);
  const titleOk = gotTitles.some((t) => wordPrefixMatch(t, wantTitle));
  // Strict `artist:"…"` search also matches featured artists
  // (e.g. Swae Lee on Post Malone's "Sunflower"), so the title is enough there.
  if (artistAlreadyFiltered) return titleOk;
  return Boolean(gotArtist) && artistOk && titleOk;
}

async function fetchDeezerPreviewAndArtwork(slot, outMp3Path) {
  if (process.env.ENCORECUT_OFFLINE === "1") return null;
  let deezerReachable = false;

  const urls = [
    `https://api.deezer.com/search/track?q=${encodeURIComponent(`artist:"${slot.artist}" track:"${slot.track_title}"`)}&limit=5`,
    `https://api.deezer.com/search?q=${encodeURIComponent(`${slot.artist} ${slot.track_title}`)}&limit=5`,
  ];

  for (const url of urls) {
    const strictArtistSearch = url.includes("/search/track?");
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;

      const json = await res.json();
      deezerReachable = true;
      const hit = (json.data || []).find(
        (item) =>
          typeof item?.preview === "string" &&
          item.preview.trim().startsWith("http") &&
          isMatchingDeezerHit(item, slot, strictArtistSearch)
      );
      if (!hit) continue;

      const dlController = new AbortController();
      const dlTimer = setTimeout(() => dlController.abort(), 12000);
      const mp3Res = await fetch(hit.preview, { signal: dlController.signal });
      clearTimeout(dlTimer);
      if (!mp3Res.ok) continue;

      const mp3Buf = Buffer.from(await mp3Res.arrayBuffer());
      if (mp3Buf.byteLength < 25_000) continue;

      writeFileAtomic(outMp3Path, mp3Buf);

      return {
        matchedTitle: hit.title || slot.track_title,
        matchedArtist: hit.artist?.name || slot.artist,
        streamUrl: hit.link || slot.stream_url,
        coverXl: hit.album?.cover_xl || slot.album_cover_xl || "",
        coverMedium: hit.album?.cover_medium || slot.album_cover_medium || "",
        bytes: mp3Buf.byteLength,
      };
    } catch {
      // Try fallback endpoint
    }
  }

  // Deezer answered but none of the hits is really this song.
  return deezerReachable ? { noMatch: true } : null;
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
    "0.24*sin(2*PI*196.00*t)*exp(-1.5*mod(t,1.333))+0.40*sin(2*PI*(50+95*exp(-26*mod(t,0.666)))*mod(t,0.666))*exp(-13*mod(t,0.666))",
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
  const hl = (caption.highlight_word || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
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
      path.join(RAW_DIR, "swae-lee-raw.mp4"),
      path.join(RUNTIME_REELS_DIR, "clip_seed_motans.mp4"),
      path.join(RUNTIME_REELS_DIR, "clip_seed_inna.mp4"),
      path.join(RUNTIME_REELS_DIR, "clip_seed_uzi.mp4"),
      path.join(RUNTIME_REELS_DIR, "clip_seed_swae.mp4"),
      path.join(RUNTIME_DIR, "jobs.json"),
    ];
    if (required.every((p) => fs.existsSync(p))) {
      const social = seedCommunitySocial({ ifNeeded: true });
      if (social.seeded) {
        console.log(
          `[EncoreCut Seed] Seeded community social data (${social.usersCount} creators, ${social.postsCount} posts, ${social.commentsCount} comments).`
        );
      } else {
        console.log("[EncoreCut Seed] Seeded demo media already present.");
      }
      return;
    }
  }

  console.log(
    "[EncoreCut Seed] Fetching real 30s Deezer studio previews & building 4 artist concert reels..."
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

  // 1. Download real 30s studio MP3 previews + official album cover art via Deezer Public API
  for (let i = 0; i < timetable.slots.length; i++) {
    const slot = timetable.slots[i];
    const outMp3Path = path.join(PREVIEWS_DIR, slot.preview_filename);

    const deezer = await fetchDeezerPreviewAndArtwork(slot, outMp3Path);
    if (
      deezer?.noMatch &&
      fs.existsSync(outMp3Path) &&
      fs.statSync(outMp3Path).size > 25_000
    ) {
      // Deezer returns "200-but-empty" when rate-limited / quota-exhausted, which
      // noMatch treats as a soft-failure. On a re-seed that must not strip correct
      // artwork nor overwrite a previously downloaded real 30s preview with a
      // synthesized tone — the sync-engine tests depend on the real previews.
      console.log(
        `  ! Deezer soft-failure for ${slot.artist} - ${slot.track_title}; keeping existing preview + artwork`
      );
      continue;
    }
    if (deezer?.noMatch) {
      // Drop artwork that an earlier (unverified) seed run may have written for
      // a different song; the UI then shows a neutral icon instead of a wrong cover.
      delete slot.album_cover_xl;
      delete slot.album_cover_medium;
      await synthesizeOfflineFallbackMp3(ffmpeg, outMp3Path, i);
      console.log(
        `  ! No exact Deezer match for ${slot.artist} - ${slot.track_title}; artwork cleared, fallback MP3 synthesized`
      );
    } else if (deezer) {
      if (deezer.coverXl) slot.album_cover_xl = deezer.coverXl;
      if (deezer.coverMedium) slot.album_cover_medium = deezer.coverMedium;
      if (deezer.streamUrl) slot.stream_url = deezer.streamUrl;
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

  writeFileAtomic(TIMETABLE_PATH, JSON.stringify(timetable, null, 2));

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
        sponsors: [
          { name: "Coca-Cola", bg: "#C8102E", fg: "#FFFFFF" },
          { name: "Banca Transilvania", bg: "#FFD100", fg: "#0A0C10" },
          { name: "Ursus", bg: "#1B3B2B", fg: "#F5D061" },
        ],
      },
      {
        slotId: "slot_inna_arena",
        rawFilename: "inna-raw.mp4",
        previewFilename: "inna.mp3",
        artist: slotMap.get("slot_inna_arena").artist,
        track: slotMap.get("slot_inna_arena").track_title,
        stageBanner: "ARENA STAGE • LIVE SET",
        sponsors: [
          { name: "eMAG", bg: "#005EB8", fg: "#FFFFFF" },
          { name: "Coca-Cola", bg: "#C8102E", fg: "#FFFFFF" },
          { name: "Bumbu", bg: "#2B1B12", fg: "#F2C14E" },
        ],
      },
      {
        slotId: "slot_lil_uzi_side",
        rawFilename: "lil-uzi-vert-raw.mp4",
        previewFilename: "lil-uzi-vert.mp3",
        artist: slotMap.get("slot_lil_uzi_side").artist,
        track: slotMap.get("slot_lil_uzi_side").track_title,
        stageBanner: "ESSENCE STAGE • LIVE SET",
        sponsors: [
          { name: "Bumbu", bg: "#2B1B12", fg: "#F2C14E" },
          { name: "Ursus", bg: "#1B3B2B", fg: "#F5D061" },
          { name: "Banca Transilvania", bg: "#FFD100", fg: "#0A0C10" },
        ],
      },
      {
        slotId: "slot_swae_lee_main",
        rawFilename: "swae-lee-raw.mp4",
        previewFilename: "swae-lee.mp3",
        artist: slotMap.get("slot_swae_lee_main").artist,
        track: slotMap.get("slot_swae_lee_main").track_title,
        stageBanner: "MAIN STAGE • LIVE SET",
        sponsors: [
          { name: "Coca-Cola", bg: "#C8102E", fg: "#FFFFFF" },
          { name: "eMAG", bg: "#005EB8", fg: "#FFFFFF" },
          { name: "Banca Transilvania", bg: "#FFD100", fg: "#0A0C10" },
        ],
      },
    ];

    // 3. Build 4 distinct 14s concert raw captures in public/seed/raw/
    const rawLoudnessBySlot = new Map();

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

      rawLoudnessBySlot.set(spec.slotId, measureLoudnessDb(ffmpeg, rawOutPath));
    }

    // 4. Pre-render 4 distinct 1080x1920 9:16 reels via Satori + FFmpeg compositor
    const preRenderSpecs = [
      { slotId: "slot_the_motans_main", outName: "clip_seed_motans.mp4" },
      { slotId: "slot_inna_arena", outName: "clip_seed_inna.mp4" },
      { slotId: "slot_lil_uzi_side", outName: "clip_seed_uzi.mp4" },
      { slotId: "slot_swae_lee_main", outName: "clip_seed_swae.mp4" },
    ];

    const masteredLoudnessBySlot = new Map();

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
        "[0:a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=120,lowpass=f=7500,volume=0.14[crowd]",
        "[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.0[studio]",
        "[crowd][studio]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,highpass=f=35,acompressor=threshold=-16dB:ratio=2.5:attack=15:release=180:makeup=1.5,loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.95[aout]"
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
      masteredLoudnessBySlot.set(item.slotId, measureLoudnessDb(ffmpeg, outPath));
      console.log(`  ✓ Pre-rendered 9:16 reel: data/runtime/reels/${item.outName}`);
    }

    // 5. Populate 6 initial ClipJob records strictly matching the locked ClipJob contract
    const motans = slotMap.get("slot_the_motans_main");
    const inna = slotMap.get("slot_inna_arena");
    const uzi = slotMap.get("slot_lil_uzi_side");
    const swae = slotMap.get("slot_swae_lee_main");

    const loudnessMeta = (slotId) => ({
      audio_mode: "replace",
      crowd_bed_pct: 14,
      audio_mastering: true,
      mastering_chain: "highpass+acompressor+loudnorm+alimiter",
      raw_mean_db: rawLoudnessBySlot.get(slotId)?.meanDb,
      raw_peak_db: rawLoudnessBySlot.get(slotId)?.peakDb,
      mastered_mean_db: masteredLoudnessBySlot.get(slotId)?.meanDb,
      mastered_peak_db: masteredLoudnessBySlot.get(slotId)?.peakDb,
    });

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
          stage_label: stageMap.get("main_stage").name,
          crowd_sentiment: "euphoric",
          kinetic_captions: motans.chorus_lyrics,
          stream_url: motans.stream_url,
          ticket_url: motans.ticket_url,
          album_cover_xl: motans.album_cover_xl,
          album_cover_medium: motans.album_cover_medium,
          duration_sec: 12.6,
          ...loudnessMeta("slot_the_motans_main"),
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
          stage_label: stageMap.get("main_stage").name,
          crowd_sentiment: "euphoric",
          kinetic_captions: motans.chorus_lyrics,
          stream_url: motans.stream_url,
          ticket_url: motans.ticket_url,
          album_cover_xl: motans.album_cover_xl,
          album_cover_medium: motans.album_cover_medium,
          duration_sec: 12.6,
          ...loudnessMeta("slot_the_motans_main"),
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
          stage_label: stageMap.get("arena_stage").name,
          crowd_sentiment: "euphoric",
          kinetic_captions: inna.chorus_lyrics,
          stream_url: inna.stream_url,
          ticket_url: inna.ticket_url,
          album_cover_xl: inna.album_cover_xl,
          album_cover_medium: inna.album_cover_medium,
          duration_sec: 12.6,
          ...loudnessMeta("slot_inna_arena"),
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
          stage_label: stageMap.get("arena_stage").name,
          crowd_sentiment: "high_energy",
          kinetic_captions: inna.chorus_lyrics,
          stream_url: inna.stream_url,
          ticket_url: inna.ticket_url,
          album_cover_xl: inna.album_cover_xl,
          album_cover_medium: inna.album_cover_medium,
          duration_sec: 12.6,
          ...loudnessMeta("slot_inna_arena"),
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
          raw_video_url: "/api/media/raw/swae-lee-raw.mp4",
          rendered_reel_url: "/api/media/reels/clip_seed_swae.mp4",
          artist_approval: "auto_approved",
          compute_cost_usd: 0.024,
        },
        meta: {
          created_at: new Date(nowMs - 28 * 60_000).toISOString(),
          updated_at: new Date(nowMs - 28 * 60_000).toISOString(),
          stage_label: stageMap.get("main_stage").name,
          crowd_sentiment: "high_energy",
          kinetic_captions: swae.chorus_lyrics,
          stream_url: swae.stream_url,
          ticket_url: swae.ticket_url,
          album_cover_xl: swae.album_cover_xl,
          album_cover_medium: swae.album_cover_medium,
          duration_sec: 12.6,
          ...loudnessMeta("slot_swae_lee_main"),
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
          stage_label: stageMap.get("side_stage").name,
          crowd_sentiment: "euphoric",
          kinetic_captions: uzi.chorus_lyrics,
          stream_url: uzi.stream_url,
          ticket_url: uzi.ticket_url,
          album_cover_xl: uzi.album_cover_xl,
          album_cover_medium: uzi.album_cover_medium,
          review_reason:
            "Audio confidence 64% < 70% • Lil Uzi Vert Manual Review Mode active",
          duration_sec: 12.6,
          ...loudnessMeta("slot_lil_uzi_side"),
        },
      },
    ];

    writeFileAtomic(
      path.join(RUNTIME_DIR, "jobs.json"),
      JSON.stringify(initialJobs, null, 2)
    );

    const artistSettings = timetable.slots.map((slot) => ({
      artist: slot.artist,
      manual_review_required: slot.manual_review_required,
      default_stage_qr: slot.stage_qr,
      updated_at: new Date().toISOString(),
    }));
    writeFileAtomic(
      path.join(RUNTIME_DIR, "artist-settings.json"),
      JSON.stringify(artistSettings, null, 2)
    );

    if (!IF_NEEDED || !fs.existsSync(path.join(RUNTIME_DIR, "supercuts.json"))) {
      fs.writeFileSync(path.join(RUNTIME_DIR, "supercuts.json"), "[]", "utf-8");
    }

    const social = seedCommunitySocial({ ifNeeded: false });

    fs.writeFileSync(SEED_FLAG, new Date().toISOString(), "utf-8");
    console.log(
      `[EncoreCut Seed] Complete: 4 real Deezer 30s studio MP3s, 4 artist concert captures, 4 9:16 reels, 6 War Room jobs, ${social.usersCount} community creators, ${social.postsCount} social posts.`
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[EncoreCut Seed] Failed:", err);
  process.exit(1);
});
