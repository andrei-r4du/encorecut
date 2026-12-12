# EncoreCut — Concert Clips. Studio Mastered.

**Zero-app-download AI concert reel engine & real-time B2B Festival War Room for live concerts and multi-stage festivals.**

EncoreCut turns clipped, distorted smartphone concert footage into studio-mastered, TikTok/Reels safe-zone **9:16 vertical reels** in seconds—directly in the mobile browser with **no app install** and **no fan account required**—while streaming live clips, artist rights approvals, multi-angle fan supercuts, brand-safety checks, and interval-verified sponsor telemetry into a real-time operations War Room.

---

## 20-Second Launch Film & Storyboard (`tools/reveal-studio`)

[![EncoreCut 20-Second Launch Film — Autoplay Preview (Click for Full 1080p 60fps with 144 BPM Sound)](tools/reveal-studio/out/encorecut-reveal-preview.gif)](tools/reveal-studio/out/encorecut-reveal-16x9.mp4)

> **▶ Autoplaying inline preview above.** Click the preview (or use the links below) to watch the full **60fps HD launch film with 144 BPM audio**:
> - **16:9 Landscape (`1920×1080`, `60fps`, `20.00s`, H.264 + AAC):** [encorecut-reveal-16x9.mp4](tools/reveal-studio/out/encorecut-reveal-16x9.mp4)
> - **9:16 Vertical (`1080×1920`, `60fps`, `20.00s`, H.264 + AAC):** [encorecut-reveal-9x16.mp4](tools/reveal-studio/out/encorecut-reveal-9x16.mp4)
> - **8-Frame Contact Sheet:** [storyboard.png](tools/reveal-studio/out/storyboard.png)

<details>
<summary><strong>View 8-Frame Beat-Synced Storyboard</strong></summary>

![EncoreCut 20-Second Launch Reveal — 8-Frame Storyboard](tools/reveal-studio/out/storyboard.png)

</details>

Re-render both videos with the built-in 144 BPM stereo DSP soundtrack, or drop in any custom MP3/WAV/M4A song and lock every visual cut to its tempo ([`tools/reveal-studio/`](tools/reveal-studio/README.md)):

```bash
cd tools/reveal-studio && npm install && npm run render

# Re-render synced to your own track & BPM
cd tools/reveal-studio && node src/cli.mjs --music <path> --bpm <bpm>
```

---

## The Problem EncoreCut Solves

At every live concert, tens of thousands of fans film the exact same drop—and almost all of those clips suffer from blown-out phone microphones, awkward framing covered by social UI chrome, zero artist rights governance, and zero measurable ROI for promoters or sponsors.

| Pain Point | Raw Smartphone Concert Clip | With EncoreCut |
| --- | --- | --- |
| **Audio Quality** | Clipped phone mic, muddy bass, wind & distortion | **Phase-locked studio master** (with optional 0–25% crowd bed) **or** broadcast-grade **FFmpeg rescue EQ & `-14 LUFS` mastering** |
| **Vertical Framing** | Uncropped/shaky video covered by TikTok/Reels HUD | Server-rendered **1080×1920 H.264/AAC** vertical reels (`object-contain` on `#000000`) with kinetic overlays locked inside the **`870×1360` safe zone** |
| **Fan Friction** | App store installs & sign-up walls kill stadium conversion | **Stage QR → mobile browser** in seconds; zero app download, zero account required |
| **Artist Rights** | Uncontrolled leaks of unreleased or restricted tracks | **Closed-loop Artist Approval Gate** with instant SSE unlock from the War Room |
| **Sponsor Proof & CRM** | Manual post-event estimates & anonymous views | **Interval-merged sponsor screen-time tracking**, brand-safety telemetry, CSV/JSON exports & opted-in Fan CRM |

---

## The 5 EncoreCut Core Worlds

Opening `/` drops fans and operators into EncoreCut's browser-native **3D WebGL Solar System** (`ENCORE CORE`), where five interactive planets map directly to every stage of the live concert reel lifecycle:

| World | Planet & Route | Who Uses It | What Happens Here |
| --- | --- | --- | --- |
| **01 Capture** | `/?planet=capture`<br>`/stage/[stageQr]` | Fans & Creators | Scan a stage QR code, film live from the phone camera, upload up to 3 MP4/MOV clips (streamed straight to disk), or trigger a 1-tap seeded stage capture. |
| **02 Reel Cinema** | `/?planet=cinema` | Fans & Creators | Watch server-rendered 9:16 H.264/AAC reels over HTTP 206 byte-range streaming; flip **`A/B LISTEN`** live between Raw Phone Mic and Studio Master; inspect measured dB loudness gain & `870×1360` safe-zone framing; download or share via WhatsApp/SMS/Email. |
| **03 War Room** | `/?planet=war-room`<br>`/war-room` | Festival & Artist Teams | Real-time B2B live console receiving every clip over SSE: manage artist approval gates, inspect/fine-tune sync offsets, stitch **multi-angle Fan Supercuts**, audit brand-safety & sponsor screen time, and export Fan CRM & ROI reports. |
| **04 Pulse Feed** | `/?planet=feed` | Fans & Community | Vertical social discovery feed (`For You`, `Following`, `Post Reel`) where fans browse and publish studio-mastered concert reels from across the venue. |
| **05 Audio Lab** | `/?planet=audio-lab` | Fans & Audio Ops | Real-time in-browser audio workbench with 5-band Web Audio EQ, 28-band FFT spectrum visualizer, keyless Deezer track search, custom stem upload, crowd-bed blend (`0%–25%`), and phase-lock sync controls. |

---

## How EncoreCut Works: End-to-End

Every clip runs through a real server-side AI + DSP + FFmpeg pipeline—never fake client timers or mocked renders.

```mermaid
flowchart LR
  QR["Stage QR / Mobile Browser\n01 Capture & 05 Audio Lab"] -->|Multipart Stream to Disk| API["POST /api/clips"]
  API --> AI["Gemini 3.8 Flash\nPeak Drop, Viral Score,\nBrand Safety & Sponsors"]
  API --> Audio["Song ID + Keyless Deezer\n30s Studio Preview\n+ Rust/WASM Phase-Lock Sync"]
  AI --> Render["FFmpeg 9:16 Compositor\nSatori/Resvg Safe-Zone PNGs\n+ -14 LUFS Master / amix normalize=0"]
  Audio --> Render
  Render --> Gate{"Rights & Brand Gate\nConfidence / Brand-Safe /\nPer-Artist Policy"}
  Gate -->|Auto-Approved| Cinema["02 Reel Cinema\nHTTP 206 A/B Listen & Download"]
  Gate -->|Pending Review| Lock["Locked Preview\nLive SSE Unlock"]
  Cinema -. "One-Tap Publish" .-> Feed["04 Pulse Feed\nVertical Fan Reels"]
  API -. "Live SSE\n(/api/events/stream?v=2)" .-> WarRoom["03 War Room\nLive Intake, Approvals,\nMulti-Angle Supercut & Sponsor ROI"]
  WarRoom -. "Approve & Publish" .-> Lock
```

### 1. Zero-App-Download Fan Workflow (`01 Capture` → `05 Audio Lab` → `02 Reel Cinema` → `04 Pulse Feed`)

1. **Stage QR or Browser Upload (`01 Capture`):**
   - A fan scans a stage QR code (e.g. `/stage/main_stage`, `/stage/arena_stage`, `/stage/side_stage`) or opens `/` in Safari/Chrome.
   - They film live (`capture="environment"`), upload up to 3 MP4/MOV clips (streamed straight to disk via `busboy` without middleware buffering), or select a 1-tap stage capture.
2. **Pre-Render Audition (`05 Audio Lab`):**
   - Fans can preview `A/B LISTEN` right in the browser with a live 5-band Web Audio Biquad EQ and 28-band FFT spectrum analyzer.
   - They pick either **`REPLACE WITH STUDIO TRACK`** (phase-locked studio master + adjustable `0%–25%` live crowd ambience) or **`RESCUE & MASTER ORIGINAL`** (keeps the raw live performance while cleaning smartphone clipping).
3. **Multimodal Peak Detection & Content Audit (Gemini):**
   - The server uploads the concert MP4 through the `@google/genai` Files API, polls until `ACTIVE`, and invokes `gemini-3.8-flash` with a strict flat `responseJsonSchema` (always cleaning up the remote file afterward; falls back deterministically to FFprobe `astats` energy peaks when offline).
   - Extracts the **peak drop window** (`peak_start_sec`–`peak_end_sec`), **viral score (`0–100`)**, kinetic caption callouts, **brand-safety status**, and **timestamped sponsor intervals**.
4. **Keyless Deezer Studio Audio Sync (Zero Spotify API):**
   - Identifies the performed song via waterfall matching (ACRCloud → Gemini multimodal live ID → Deepgram / timetable fallback) and fetches the 30-second rights-cleared studio preview from the keyless **Deezer Public API** (cached locally under `data/runtime/previews/` with automatic offline fallback to `public/seed/previews/`).
   - An embedded **Rust/WebAssembly DSP kernel** (`native/encore-dsp`) extracts 20 Hz Goertzel chromagrams and onset flux to calculate exact `sync_offset_sec`, live pitch shift, and tempo drift—with a **Smart Sync Guard** that refuses an out-of-window swap so reels never drift out of sync.
5. **Server-Side 9:16 Mastered Reel Render (FFmpeg + Satori/Resvg):**
   - **Overlays:** Renders crisp `1080×1920` transparent kinetic PNG overlays via `satori` + `@resvg/resvg-js` using bundled `@fontsource/space-grotesk` (never FFmpeg `drawtext`) strictly inside the TikTok/Reels **`870×1360` safe zone**.
   - **Audio & Video Mastering:** FFmpeg composites the `1080×1920` H.264 (`yuv420p`, `+faststart`) vertical reel and mixes the phase-locked studio master + crowd bed (`amix` with `normalize=0`) through compression, `-14 LUFS` `loudnorm`, and peak limiting, measuring true raw-vs-mastered loudness delta (`volumedetect`).
6. **Instant `A/B LISTEN` & `Pulse Feed` Share (`02 Reel Cinema` → `04 Pulse Feed`):**
   - Local MP4/MP3 media streams via `/api/media/[bucket]/[filename]` with full **RFC 7233 HTTP 206 Partial Content** (`Accept-Ranges: bytes`, `HEAD`) so mobile Safari and Chrome scrub cleanly and keep **`A/B LISTEN`** (Raw Mic ↔ Studio Master) frame-synced.
   - Fans download their 9:16 reel, share directly via WhatsApp/SMS/Email, or publish straight to **`04 Pulse Feed`**.

---

### 2. B2B Festival & Artist Operations Workflow (`03 War Room`)

While fans capture and share, festival producers, artist managers, and brand teams operate out of **`/war-room`**:

- **Live SSE Clip Intake (`/api/events/stream?v=2`):** Every new upload and pipeline stage update streams into the War Room in real time without polling, conforming strictly to the locked `ClipJob` contract (`src/lib/schema.ts`).
- **Closed-Loop Artist Approval Gate:** Artists can toggle between **Auto-Approve** and **Manual Approval** (`GET/PATCH /api/artists`). Clips with `<70%` audio match confidence, `brand_safe: false`, or Manual Approval land in the **Approvals Queue** (`needs_review`). Clicking **Approve & Publish** pushes an immediate SSE event that unlocks HD download & sharing on the fan's phone in real time.
- **Multi-Angle Fan Supercut Stitching (`POST /api/supercut`):** Select 2–5 fan clips from the same song (Front Row, Pit, Balcony) and stitch them server-side via FFmpeg into a single beat-paced, multi-angle vertical recap locked to one continuous studio audio master.
- **Sponsor & Brand-Safety Telemetry:** Merges overlapping sponsor appearance timestamps (`src/lib/sponsors.ts`) so screen time is never double-counted, supports click-to-filter proof reels per brand, flags unsafe clips before publication, and exports **Proof-of-Performance (CSV/JSON)** and **opted-in Fan CRM leads (CSV)** tagged by artist, stage, and channel.

---

## Architecture & Tech Stack

| Layer | Technology |
| --- | --- |
| **Web App & 3D Navigation** | Next.js (App Router, TypeScript), React, Three.js / WebGL (`SolarSystemNav`), offline-baked PBR planet textures (`tools/planet-forge`) |
| **Multimodal Video AI** | `@google/genai` (`gemini-3.8-flash` Files API + structured `responseJsonSchema`) with FFprobe `astats` deterministic fallback |
| **Song ID & Studio Audio** | Keyless **Deezer Public API** (no Spotify API), optional ACRCloud / Deepgram adapters, Rust/WASM 20 Hz Goertzel chromagram sync (`native/encore-dsp`) |
| **Video & Overlay Engine** | Server-side FFmpeg (`ffmpeg-static` / `ffprobe-static`, H.264/AAC, `-14 LUFS`, `amix normalize=0`), `satori` + `@resvg/resvg-js` (`@fontsource/space-grotesk`) |
| **Streaming & Persistence** | RFC 7233 HTTP 206 Partial Content media server, Server-Sent Events (`/api/events/stream?v=2`), atomic local JSON store + optional Supabase Postgres/Realtime |
| **Launch Film Generator** | Standalone [`tools/reveal-studio/`](tools/reveal-studio/README.md) — HTML5 Canvas + Playwright headless Chromium + Node 48kHz stereo DSP + FFmpeg (`16:9` & `9:16` @ `60fps`) |

### Repository Layout
- `src/app/` — App Router pages (`/`, `/stage/[stageQr]`, `/war-room`, `/live`) and API routes (`/api/clips`, `/api/supercut`, `/api/media/[bucket]/[filename]`, `/api/events/stream`, `/api/tracks/search`, `/api/artists`)
- `src/lib/pipeline/` — Audio matching, Rust/WASM sync, Gemini video analysis, Satori/Resvg safe-zone overlays, FFmpeg 9:16 reel & Supercut renderers
- `src/lib/schema.ts` — Locked `ClipJob` Zod/TypeScript contract (`job_id`, `status`, `fan`, `audio_match`, `video_analysis`, `outputs`, optional `meta`)
- `native/encore-dsp/` — Rust/WebAssembly acoustic phase-lock DSP kernel
- `tools/reveal-studio/` — Standalone 144 BPM 60fps launch promo video & storyboard generator
- `tools/planet-forge/` — Offline Rust procedural planetary texture & multiverse manifest generator

---

## Local Setup (Zero API Keys Required)

**Requirements:** Node.js 20+ (FFmpeg & FFprobe are bundled automatically via `ffmpeg-static` / `ffprobe-static`).

```bash
npm install
npm run dev
```

- On first run, `predev` seeds real keyless 30s Deezer studio previews (with offline fallback), animated concert captures, and initial War Room jobs.
- Binds to `0.0.0.0:3000` (override with `PORT`) so phones on the same Wi-Fi can scan stage QR codes directly.
- Optional cloud upgrades: copy `.env.example` to `.env.local` (never commit `.env.local`) to enable live `GEMINI_API_KEY`, `ACRCLOUD_*`, `DEEPGRAM_API_KEY`, or `SUPABASE_*` adapters.

```bash
# Verification
npm run typecheck   # TypeScript check
npm test            # Vitest suite (schema, audio sync, FFmpeg render, HTTP 206)
npm run build       # Production Next.js build
```
