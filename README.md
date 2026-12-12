# EncoreCut — 3D Spatial Concert Reel Studio & Live Festival War Room

**Built for Beach, Please! (July 7–11, 2027) × NIBIRU 2027 (74-Day Black Sea Festival City Season).**

EncoreCut turns distorted smartphone concert clips into studio-synced, TikTok/Reels safe-zone 9:16 vertical reels in seconds—with **zero app download** and **zero fan accounts**—while streaming real-time sponsor attribution, artist rights approvals, multi-angle fan supercuts, and opted-in fan CRM leads straight into a live B2B Festival War Room.

---

## Architecture Overview

```mermaid
flowchart LR
  Fan["Fan Phone (Stage QR / Film Live / Upload MP4)"] --> API["POST /api/clips"]
  API --> S1["Stage 1: Audio ID & Studio Master\nACRCloud / Metadata / Gemini / Deezer 30s"]
  API --> S2["Stage 2: Multimodal Video Analysis\n@google/genai Gemini 3.8 Flash / FFprobe astats"]
  S1 --> S3["Stage 3: 9:16 Compositor\nSatori + Resvg PNGs + FFmpeg H.264 / -14 LUFS"]
  S2 --> S3
  S3 --> Gate{"Rights & Confidence Gate\n(<70% / Brand Safety / Artist Mode)"}
  Gate -->|Auto-Approved| Ready["Reel Cinema (HTTP 206 A/B Sync + Share / WhatsApp)"]
  Gate -->|Needs Review| Lock["Locked Preview (Live SSE Listener)"]
  API -. "Live SSE (/api/events/stream?v=2)" .-> WR["War Room Dashboard\nClips, Supercut, Approvals, Sponsors & ROI, Fan CRM"]
  WR -. "Approve & Publish" .-> Lock
```

---

## Quick Start (Zero API Keys Required)

**Requirements:** Node.js 20+ (FFmpeg & FFprobe are bundled automatically via `ffmpeg-static` / `ffprobe-static`).

```bash
npm install
npm run dev
```

- On first boot, `predev` (`scripts/seed-demo-media.mjs --if-needed`) fetches real keyless 30-second artist previews from Deezer (with automatic offline fallback), renders 4 distinct 24fps animated artist captures & pre-rendered 9:16 reels (*The Motans*, *INNA*, *Lil Uzi Vert*, *Swae Lee*), and seeds 6 War Room jobs.
- Binds to `0.0.0.0:3000` (override with `PORT`).
- **Solar System Overview**: `http://127.0.0.1:3000/` (use the 3-planet 3D Solar System or the 1-click bottom Pipeline Stepper)
  - `01 CAPTURE & UPLOAD` — One seamless studio form: film live from mobile camera (`capture="environment"`), upload up to 3 MP4/MOV clips, or pick 1-tap stage captures; auto-identify tracks via Gemini 3.8 Flash live song ID or search keyless Deezer (or attach a full studio `.mp3`/`.wav` stem); choose `RESCUE & MASTER ORIGINAL` (real-time 5-band Web Audio Biquad EQ + FFmpeg rescue chain) or `REPLACE WITH STUDIO TRACK` (with 20 Hz Chromagram + Onset Flux phase-lock & Smart Sync Guard) + Crowd Ambience slider, and audition live with 28-band FFT `A/B LISTEN`
  - `02 REEL CINEMA` — 9:16 playback over RFC 7233 HTTP 206 byte-range streaming with synced Raw vs Master A/B switching, measured FFmpeg loudness delta (`dB`), Smart Sync Guard telemetry, TikTok/Reels `870×1360` Safe-Zone HUD, live artist-clearance unlock, WhatsApp/SMS/email delivery link, and `createPortal` `100dvh` black-bar fullscreen
  - `03 WAR ROOM` — Live Clips & Multi-Angle Fan Supercut stitching (2–5 same-song clips), per-artist Manual Approval gates & `<70%` review queue, Clip Inspector with manual studio sync-offset fine-tuning, Sponsor Proof-of-Performance (click-to-filter + CSV/JSON export) & Beach, Please! → NIBIRU 2027 ROI Simulator, and Fan CRM CSV export
- **Direct Routes**: `/stage/main_stage`, `/stage/arena_stage`, `/stage/side_stage`, `/war-room`.
- **Real Concert Footage Drop-In**: Place real concert `.mp4` clips in `custom-concert-clips/` and re-run `npm run seed`.

---

## Festival Unit Economics (150,000 Attendees)

| Metric | Conservative (10% Opt-In) | Target (25% Opt-In) |
| --- | ---: | ---: |
| Opted-In Fan CRM Leads | 15,000 | 37,500 |
| Studio-Synced 9:16 Reels (1.5×/fan) | 22,500 | 56,250 |
| Compute Cost (~€0.023 / reel) | €517.50 | €1,293.75 |
| Projected Organic Views (800–2,000/reel) | 18.0M – 45.0M | 45.0M – 112.5M |
| Earned Media Value (€3 CPM) | €54K – €135K | €135K – €337.5K |
| NIBIRU 2027 Pass Cross-Sell (1.5% @ €90) | €20.25K | €50.63K |
| B2B Sponsor Season Tier (25 brands @ €10K) | €250K | €250K |

---

## 2-Minute Live Judge Demo Script

1. **Overview (`/`):** Show the 3D WebGL Solar System, open **Pipeline** in the top-right to verify live adapters, and tap **Start Studio** (or scan **QR** on a judge's phone to open `/stage/main_stage`).
2. **Audio Lab (`02`):** Click **Play** in `A/B LISTEN` and toggle `RAW MIC` ↔ `PROCESSED` in `RESCUE & MASTER ORIGINAL` (real Web Audio EQ DSP + live FFT) and `REPLACE WITH STUDIO TRACK`, or search any arbitrary song via Deezer.
3. **Live Render & Closed-Loop Rights Gate (`03` ↔ `04`):** Render a **Lil Uzi Vert** clip (Manual Approval active). Watch live SSE Stage 1+2 → Stage 3 updates in Reel Cinema, see the **Preview Only · Awaiting Artist Sign-Off** lock, then click **Approve & Publish** in War Room → Reel Cinema unlocks HD Download & WhatsApp delivery live.
4. **War Room B2B Value (`04`):** Select 2 clips of *The Motans — Weekend* → click **Supercut** to stitch a real multi-angle FFmpeg edit. Open **Sponsors & ROI** → click **Coca-Cola** to filter proof reels, export Proof-of-Performance CSV/JSON, and export **Fan CRM** CSV.

---

## Verification Commands

```bash
npm run typecheck   # tsc --noEmit
npm test            # Vitest suite (schema, economics, audio match, 24fps motion, FFmpeg 9:16 + loudness, HTTP 206)
npm run build       # Production Next.js build
npm start           # Run production server on port 3000
```

## Optional Live Cloud Adapters

Copy `.env.example` to `.env.local` to switch adapters from `FALLBACK` to `LIVE`:

- `GEMINI_API_KEY` (+ optional `GEMINI_MODEL=gemini-3.8-flash`) — `@google/genai` multimodal drop-window, arbitrary song ID, viral score, kinetic captions & sponsor audit
- `ACRCLOUD_HOST`, `ACRCLOUD_ACCESS_KEY`, `ACRCLOUD_ACCESS_SECRET` — HMAC-SHA1 audio fingerprinting
- `DEEPGRAM_API_KEY` (+ optional `SETLISTFM_API_KEY`) — Nova-3 word-level lyric alignment fallback
- `PEXELS_API_KEY` or `PIXABAY_API_KEY` — Live concert/festival stock video clips cached locally
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` — Postgres persistence & Supabase Realtime (schema in `supabase/migrations/001_encorecut.sql`)
