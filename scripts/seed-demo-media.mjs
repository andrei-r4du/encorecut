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
    shell: false,
  });
  if (probe.status === 0) return "ffmpeg";
  const staticPath = require("ffmpeg-static");
  if (staticPath && fs.existsSync(staticPath)) return staticPath;
  throw new Error("Could not resolve ffmpeg binary for seeding.");
}

function runFfmpeg(ffmpegBin, args, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { windowsHide: true, shell: false });
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`FFmpeg timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    proc.stderr.on("data", (d) => {
      stderr += d.toString("utf-8");
      if (stderr.length > 128 * 1024) stderr = stderr.slice(-128 * 1024);
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stderr);
      else reject(new Error(`FFmpeg failed (${code}): ${stderr.slice(-700)}`));
    });
  });
}

function measureLoudnessDb(ffmpegBin, filePath) {
  try {
    const res = spawnSync(
      ffmpegBin,
      [
        "-hide_banner",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        filePath,
        "-af",
        "volumedetect",
        "-f",
        "null",
        "-",
      ],
      { encoding: "utf-8", windowsHide: true, shell: false, timeout: 10_000 }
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

function isTrustedDeezerPreview(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === "dzcdn.net" || host.endsWith(".dzcdn.net");
  } catch {
    return false;
  }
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        redirect: "error",
      });
      if (!res.ok) continue;

      const json = await res.json();
      deezerReachable = true;
      const hit = (json.data || []).find(
        (item) =>
          typeof item?.preview === "string" &&
          isTrustedDeezerPreview(item.preview.trim()) &&
          isMatchingDeezerHit(item, slot, strictArtistSearch)
      );
      if (!hit) continue;

      const dlController = new AbortController();
      const dlTimer = setTimeout(() => dlController.abort(), 12000);
      let mp3Buf = null;
      try {
        const mp3Res = await fetch(hit.preview, {
          signal: dlController.signal,
          redirect: "error",
        });
        if (!mp3Res.ok) continue;
        const declared = Number(mp3Res.headers.get("content-length") ?? "0");
        if (Number.isFinite(declared) && declared > 15 * 1024 * 1024) continue;
        mp3Buf = Buffer.from(await mp3Res.arrayBuffer());
      } finally {
        clearTimeout(dlTimer);
      }
      if (!mp3Buf || mp3Buf.byteLength < 25_000 || mp3Buf.byteLength > 15 * 1024 * 1024) continue;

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
    } finally {
      clearTimeout(timer);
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
    const MAX_BYTES = 60 * 1024 * 1024;
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 20_000);
    let tmp = null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return false;
      const r = await fetch(url, { signal: c.signal });
      if (!r.ok) return false;
      const declared = Number(r.headers.get("content-length") ?? "0");
      if (Number.isFinite(declared) && declared > MAX_BYTES) return false;
      const b = Buffer.from(await r.arrayBuffer());
      if (b.byteLength < 50_000 || b.byteLength > MAX_BYTES) return false;
      tmp = `${dest}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, b);
      fs.renameSync(tmp, dest);
      tmp = null;
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(t);
      if (tmp) {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          // ignore
        }
      }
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
            if (!Number.isSafeInteger(v.id) || v.id <= 0) continue;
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
          if (!Number.isSafeInteger(hit.id) || hit.id <= 0) continue;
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
  const timetable = JSON.parse(fs.readFileSync(TIMETABLE_PATH, "utf-8"));

  if (IF_NEEDED && fs.existsSync(SEED_FLAG)) {
    const jobsPath = path.join(RUNTIME_DIR, "jobs.json");
    const required = [
      jobsPath,
      ...timetable.slots.map((s) => path.join(PREVIEWS_DIR, s.preview_filename)),
      ...timetable.slots.map((s) => path.join(RAW_DIR, s.sample_raw_filename)),
    ];
    let reelsOk = false;
    if (fs.existsSync(jobsPath)) {
      try {
        const jobs = JSON.parse(fs.readFileSync(jobsPath, "utf-8"));
        reelsOk =
          Array.isArray(jobs) &&
          jobs.length >= timetable.slots.length &&
          jobs.every((j) => {
            const url = j?.outputs?.rendered_reel_url || "";
            const name = path.basename(url);
            return name && fs.existsSync(path.join(RUNTIME_REELS_DIR, name));
          });
      } catch {
        reelsOk = false;
      }
    }
    if (reelsOk && required.every((p) => fs.existsSync(p))) {
      const social = seedCommunitySocial({ ifNeeded: true });
      if (social.seeded) {
        console.log(
          `[EncoreCut Seed] All ${timetable.slots.length} curated stadium concert showcase assets present; seeded community social data (${social.usersCount} creators, ${social.postsCount} posts, ${social.commentsCount} comments).`
        );
      } else {
        console.log(
          `[EncoreCut Seed] All ${timetable.slots.length} curated stadium concert showcase assets already present.`
        );
      }
      return;
    }
  }

  console.log(
    `[EncoreCut Seed] Ensuring ${timetable.slots.length} real 30s Deezer studio previews & stadium concert reels...`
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

  // 1. Download real 30s studio MP3 previews + official album cover art via Deezer Public API
  for (let i = 0; i < timetable.slots.length; i++) {
    const slot = timetable.slots[i];
    const outMp3Path = path.join(PREVIEWS_DIR, slot.preview_filename);
    if (fs.existsSync(outMp3Path) && fs.statSync(outMp3Path).size > 100_000) {
      continue;
    }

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
    const stageMap = new Map(timetable.stages.map((s) => [s.stage_qr, s]));

    // 3. Preserve existing real Clipomania raw stadium clips; synthesize only if missing
    const rawLoudnessBySlot = new Map();

    for (let idx = 0; idx < timetable.slots.length; idx++) {
      const slot = timetable.slots[idx];
      const rawOutPath = path.join(RAW_DIR, slot.sample_raw_filename);
      const previewPath = path.join(PREVIEWS_DIR, slot.preview_filename);

      if (!fs.existsSync(rawOutPath) || fs.statSync(rawOutPath).size < 100_000) {
        const stage = stageMap.get(slot.stage_qr) ?? timetable.stages[0];
        await renderAnimatedConcertSceneMp4({
          ffmpegBin: ffmpeg,
          artist: slot.artist,
          trackTitle: slot.track_title,
          stageTag: slot.venue || stage.short_tag,
          sponsors: (slot.expected_sponsors || ["Coca-Cola", "Ursus"]).map((name) => ({
            name,
            bg: "#111318",
            fg: "#F7F8FC",
          })),
          durationSec: 14,
          outputPath: rawOutPath,
          width: 720,
          height: 1280,
          fps: 24,
          loopSeconds: 2,
          audioExtraInputs: [
            "-ss",
            String(slot.default_sync_offset_sec || 0),
            "-t",
            "14",
            "-i",
            previewPath,
          ],
          audioFilterArgs: "[3:a]aresample=48000,highpass=f=220,lowpass=f=3200[aout]",
          audioMap: "[aout]",
        });
      }

      rawLoudnessBySlot.set(slot.id, measureLoudnessDb(ffmpeg, rawOutPath));
    }

    // 4. Pre-render 1080x1920 9:16 showcase reels via Satori + FFmpeg compositor
    const masteredLoudnessBySlot = new Map();
    const initialJobs = [];
    const nowMs = Date.now();

    for (let idx = 0; idx < timetable.slots.length; idx++) {
      const slot = timetable.slots[idx];
      const stage = stageMap.get(slot.stage_qr) ?? timetable.stages[0];
      const rawPath = path.join(RAW_DIR, slot.sample_raw_filename);
      const previewPath = path.join(PREVIEWS_DIR, slot.preview_filename);
      const slug = slot.preview_filename.replace(/\.mp3$/i, "");
      const num = String(idx + 1).padStart(2, "0");
      const jobId = `clip_show_${num}_${slug}`;
      const outName = `${jobId}.mp4`;
      const outPath = path.join(RUNTIME_REELS_DIR, outName);

      if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 200_000) {
        const badgePath = path.join(tempDir, `${slot.id}-badge.png`);
        await renderBadgeOverlay(slot, slot.venue || stage.short_tag, fonts, badgePath);

        const capPaths = [];
        for (let i = 0; i < Math.min(4, (slot.chorus_lyrics || []).length); i++) {
          const cap = slot.chorus_lyrics[i];
          const cp = path.join(tempDir, `${slot.id}-cap-${i}.png`);
          await renderCaptionOverlay(
            cap,
            i % 2 === 0 ? "#D9FF00" : "#FF4D1C",
            fonts,
            cp
          );
          capPaths.push({ path: cp, start: cap.start_sec, end: cap.end_sec });
        }

        const cropX = typeof slot.crop_x_ratio === "number" ? slot.crop_x_ratio : 0.5;
        const offsetSec = Math.max(0, Number(slot.default_sync_offset_sec || 0));
        const clipDur = Number(Math.min(27.5, Math.max(12, 29.8 - offsetSec)).toFixed(2));
        const args = [
          "-y",
          "-ss",
          "0",
          "-t",
          String(clipDur),
          "-i",
          rawPath,
          "-ss",
          String(offsetSec),
          "-t",
          String(clipDur),
          "-i",
          previewPath,
          "-i",
          badgePath,
        ];
        for (const c of capPaths) args.push("-i", c.path);

        const fParts = [
          `[0:v]scale=1136:2020:force_original_aspect_ratio=increase,crop=1080:1920:x='max(0,min(iw-1080,(iw-1080)*${cropX.toFixed(3)}+10*sin(t*0.85)))':y='max(0,min(ih-1920,(ih-1920)*0.42+10*cos(t*0.75)))',setsar=1,fps=30,eq=contrast=1.08:saturation=1.14:brightness=0.01,unsharp=3:3:0.45:3:3:0.0[vbase]`,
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
          "[0:a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=120,lowpass=f=7500,volume=0.12[crowd]",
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
        console.log(`  ✓ Pre-rendered 9:16 reel: data/runtime/reels/${outName}`);
      }

      masteredLoudnessBySlot.set(slot.id, measureLoudnessDb(ffmpeg, outPath));
      const needsReview = Boolean(slot.manual_review_required);
      initialJobs.push({
        job_id: jobId,
        status: needsReview ? "needs_review" : "completed",
        fan: {
          contact: `+4072241${String(8000 + idx * 137).slice(-4)}`,
          channel: idx % 3 === 0 ? "whatsapp" : idx % 3 === 1 ? "email" : "sms",
          ugc_consent: true,
          stage_qr: slot.stage_qr,
        },
        audio_match: {
          artist: slot.artist,
          track_title: slot.track_title,
          match_method: "acrcloud",
          confidence: 0.94,
          sync_offset_sec: Number(slot.default_sync_offset_sec || 0),
          studio_preview_url: `/api/media/previews/${slot.preview_filename}`,
        },
        video_analysis: {
          peak_start_sec: 0,
          peak_end_sec: 27.5,
          viral_score: Math.max(88, 97 - idx),
          brand_safe: true,
          detected_sponsors: (slot.expected_sponsors || ["Coca-Cola", "Ursus"]).map(
            (brand, sIdx) => ({
              brand,
              visible_sec: Number((9.5 - sIdx * 1.8).toFixed(1)),
              confidence: Number((0.92 - sIdx * 0.03).toFixed(2)),
            })
          ),
        },
        outputs: {
          raw_video_url: `/api/media/raw/${slot.sample_raw_filename}`,
          rendered_reel_url: `/api/media/reels/${outName}`,
          artist_approval: needsReview ? "pending_review" : "auto_approved",
          compute_cost_usd: 0.024,
        },
        meta: {
          created_at: new Date(nowMs - (idx + 1) * 5 * 60_000).toISOString(),
          updated_at: new Date(nowMs - (idx + 1) * 5 * 60_000).toISOString(),
          stage_label: slot.venue || stage.name,
          crowd_sentiment: "euphoric",
          kinetic_captions: slot.chorus_lyrics || [],
          stream_url: slot.stream_url,
          ticket_url: slot.ticket_url,
          album_cover_xl: slot.album_cover_xl,
          album_cover_medium: slot.album_cover_medium,
          duration_sec: 27.5,
          audio_mode: "replace",
          crowd_bed_pct: 12,
          audio_mastering: true,
          mastering_chain: "highpass+acompressor+loudnorm+alimiter",
          sync_status: "locked",
          raw_mean_db: rawLoudnessBySlot.get(slot.id)?.meanDb,
          raw_peak_db: rawLoudnessBySlot.get(slot.id)?.peakDb,
          mastered_mean_db: masteredLoudnessBySlot.get(slot.id)?.meanDb,
          mastered_peak_db: masteredLoudnessBySlot.get(slot.id)?.peakDb,
          ...(needsReview
            ? {
                review_reason: `${slot.artist} Manual Review Mode active — awaiting tour management sign-off`,
              }
            : {}),
        },
      });
    }

    writeFileAtomic(
      path.join(RUNTIME_DIR, "jobs.json"),
      JSON.stringify(initialJobs, null, 2)
    );

    const seenArtists = new Set();
    const artistSettings = [];
    for (const slot of timetable.slots) {
      if (seenArtists.has(slot.artist)) continue;
      seenArtists.add(slot.artist);
      artistSettings.push({
        artist: slot.artist,
        manual_review_required: slot.manual_review_required,
        default_stage_qr: slot.stage_qr,
        updated_at: new Date().toISOString(),
      });
    }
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
      `[EncoreCut Seed] Complete: ${timetable.slots.length} real stadium concert reels & War Room jobs, ${social.usersCount} community creators, ${social.postsCount} social posts.`
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[EncoreCut Seed] Failed:", err);
  process.exit(1);
});
