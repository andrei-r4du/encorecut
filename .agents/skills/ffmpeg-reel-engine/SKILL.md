---
name: ffmpeg-reel-engine
description: Guides server-side 1080x1920 vertical concert reel compositing, Satori and Resvg safe-zone kinetic PNG overlay generation, FFmpeg audio mixing with normalize=0, and multi-angle fan Supercut stitching in EncoreCut. Don't use for frontend React layout styling or database queries.
---

# FFmpeg 9:16 Reel Engine & Satori Overlay Pipeline

## 1. Binary Resolution
Always resolve binaries through `src/lib/ffmpeg/binaries.ts`:
- Prefer executable `ffmpeg` and `ffprobe` on system `PATH` if available (`spawnSync(..., ["-version"])` succeeds).
- Automatically fall back to `ffmpeg-static` and `ffprobe-static`.
- Keep `"ffmpeg-static"`, `"ffprobe-static"`, and `"@resvg/resvg-js"` listed in `next.config.ts` under `serverExternalPackages`.

## 2. Satori + `@resvg/resvg-js` Safe-Zone Kinetic Overlays
NEVER use FFmpeg `drawtext` (fragile fontconfig paths across Windows/Linux/macOS). Render crisp 1080×1920 transparent PNG layers instead:

1. **Bundled Font Loading**:
   - Read `.woff` bytes directly from `node_modules/@fontsource/space-grotesk/files/` (weights 500 and 700; also load `@fontsource/jetbrains-mono` 500/700 for timecode badges if needed).
   - Instantiate Resvg with `new Resvg(svg, { font: { loadSystemFonts: false } })` so rendering is deterministic and fast on headless Linux and Windows.
2. **Cross-Platform TikTok / Reels / Shorts Safe Box**:
   - Total frame: `1080x1920`.
   - Occluded UI margins: **Top 160px**, **Bottom 400px**, **Right 140px**, **Left 70px**.
   - Safe Box: `X: 70px..940px` (`width: 870px`), `Y: 160px..1520px` (`height: 1360px`).
   - Persistent top-left badge: anchored at `X: 80px, Y: 176px` containing `Artist • Track Title • Stage Tag` and a `STUDIO SYNCED` pill.
   - Timed kinetic lyric cards: anchored strictly within `Y: 1350px..1490px`, `X: 76px..932px` using a high-contrast translucent obsidian pill (`rgba(7,8,10,0.82)`), bold uppercase Space Grotesk text, and active Pyro Orange (`#FF5500`) / Signal Volt (`#D4FF00`) highlight word.

## 3. Single-Clip 9:16 FFmpeg Compositor (`src/lib/pipeline/render-reel.ts`)
Spawn FFmpeg via `child_process.spawn` (no shell interpolation):
1. **Trim & Aspect-Ratio Smart Crop**:
   - Trim input video to `[peak_start_sec, peak_end_sec]` clamped to `10–25s` (or full duration if shorter than 10s).
   - Smart-crop any 16:9, 4:3, or 9:16 source to `1080x1920`:
     `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,eq=contrast=1.06:saturation=1.12`
2. **Timed PNG Overlay Compositing**:
   - Pass persistent badge PNG and each timed lyric PNG as extra inputs (`-i overlay.png`).
   - Chain `overlay=0:0` for persistent badge and `overlay=0:0:enable='between(t,t0,t1)'` for each kinetic caption.
3. **Acoustic Rescue Audio Mix (`normalize=0`)**:
   - Input 0 audio (raw crowd mic): `atrim=start=<peakStart>:duration=<dur>,asetpts=PTS-STARTPTS,volume=0.18`
   - Studio 30s MP3 preview seeked to `sync_offset_sec`: `-ss <syncOffset> -i <studioPreview>` -> `atrim=0:<dur>,asetpts=PTS-STARTPTS,volume=1.0`
   - Mix with **`amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95`**. Never omit `normalize=0`, otherwise FFmpeg halves the studio master volume.
4. **Output Encoding**:
   - `-c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 192k -ar 48000 -ac 2`

## 4. Multi-Angle Artist Supercut (`src/lib/pipeline/render-supercut.ts`)
- Accept 2–5 `job_id`s matching the same song.
- Slice chronological `3–4s` visual cuts across the fan angles, scale/crop each to `1080x1920` (`fps=30,setsar=1`), concatenate video segments (`concat=n=K:v=1:a=0`), and optionally concatenate matching 15% crowd audio (`volume=0.15`).
- Lay the continuous 30s studio master (`volume=1.0`) underneath via `amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95`.
- Burn a Satori/Resvg safe-zone `"OFFICIAL MULTI-ANGLE FAN SUPERCUT"` header overlay (`X: 80, Y: 176`).
- Output faststart H.264/AAC MP4 under `data/runtime/supercuts/`.
