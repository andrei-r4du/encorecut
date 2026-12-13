# ENCORECUT

[![Live Demo](https://img.shields.io/badge/LIVE_DEMO-veilix.club%2Fhackstage--encorecut-D9FF00?style=for-the-badge&labelColor=07070A)](https://veilix.club/hackstage-encorecut)

**Concert clips. Studio mastered. Straight from the browser.**

 **Live Prototype:** [https://veilix.club/hackstage-encorecut](https://veilix.club/hackstage-encorecut)

<p align="center">
  <img src="docs/media/encorecut-reveal-preview.gif" alt="EncoreCut — 20-second Launch Reveal Motion Graphic" width="100%" />
</p>

EncoreCut is a zero-app-download concert reel engine and a real-time B2B Festival War Room. A fan scans a stage QR code, films or uploads a noisy phone clip, and gets back a studio-mastered **1080×1920 (9:16)** reel in seconds. Festival teams watch every clip arrive live.

![EncoreCut — 3D Solar System navigation](docs/screenshots/01-solar-system.png)

| Capture & Audio Lab | Reel Cinema (`A/B LISTEN`) | Pulse Feed & War Room |
| --- | --- | --- |
| ![Capture and audio](docs/screenshots/02-capture-audio.png) | ![Reel Cinema](docs/screenshots/03-reel-cinema.png) | ![Pulse Feed and War Room](docs/screenshots/04-pulse-warroom.png) |

---

## Problem & Solution

**Problem:** Thousands of fans film the same drop, but their clips have clipped phone-mic audio and framing that social UI covers. Artists have no say over what gets shared, and promoters and sponsors get no measurable return.

**Solution:** EncoreCut runs a real server-side pipeline, with no fake timers and no stubbed renders. It finds the peak moment, matches the song, and replaces or rescues the audio. It then renders a 9:16 reel and routes it through an artist-approval gate into a live War Room.

- **No app install and no fan account.** It runs in mobile Safari or Chrome.
- **No mandatory external API keys.** Every adapter has an offline fallback, so `npm install && npm run dev` works with zero keys.

---

## Highlights

- **5 interactive worlds (`01`–`05`)** in a browser-native 3D solar system:
  `01 Capture` · `02 Reel Cinema` · `03 War Room` · `04 Pulse Feed` · `05 Audio Lab`.
- **Offline Rust Planet-Forge engine** (`tools/planet-forge`) bakes multi-LOD **WebP/KTX2** planet textures. The scene is built to stay under **50 draw calls**, and a **2D fallback** covers devices without WebGL.
- **Real FFmpeg mastering:** `1080x1920` H.264/AAC (`yuv420p`, `+faststart`), `-14 LUFS` loudness, and live **`A/B LISTEN`** between Raw Phone Mic and Studio Master.
- **Pulse Feed:** a TikTok-style vertical feed (`For You`, `Following`, `Post Reel`) for studio-mastered fan reels.
- **War Room:** live SSE clip intake, a closed-loop artist approval gate, multi-angle **Fan Supercut** stitching, merged sponsor screen-time and brand-safety telemetry, and opted-in **Fan CRM** CSV/JSON exports.
- **Live spotlight onboarding guide:** a guided tour (`src/lib/tour/`, `OnboardingTour.tsx`) that highlights the real UI step by step.
- **Security hardening:** CSP, `X-Content-Type-Options` and `X-Frame-Options` headers, input sanitization, and War Room API-key auth that fails closed in production. Tests cover auth, SSRF, XSS headers and supply-chain hygiene (`tests/security/`).

---

## Architecture & Tech Stack

- **Web app & 3D nav:** Next.js (App Router) + React + TypeScript. `SolarSystemNav` draws the five worlds with Three.js/WebGL, using pre-baked Planet-Forge textures.
- **Video AI:** `@google/genai` uploads the clip, polls the Files API until `ACTIVE`, and requests flat structured JSON. It returns the peak window, viral score, brand safety and sponsor intervals. Without a key it falls back to FFprobe energy-peak detection.
- **Song ID & studio audio:** a waterfall of optional fingerprint adapters (ACRCloud, AudD, Deepgram) and the keyless **Deezer Public API** for 30-second previews. Previews are cached in `data/runtime/previews/` with a seeded offline fallback in `public/seed/previews/`.
- **Sync DSP:** a Rust/WebAssembly kernel (`native/encore-dsp`) computes `sync_offset_sec` from chromagram and onset analysis. A JS path is available with `ENCORE_DSP=js`.
- **Render engine:** FFmpeg and FFprobe (system binaries if present, otherwise `ffmpeg-static` / `ffprobe-static`) composite the reel. `satori` + `@resvg/resvg-js` draw `1080×1920` PNG overlays inside the `870×1360` safe zone. Audio is mixed with `amix normalize=0`.
- **Streaming & persistence:** `/api/media/[bucket]/[filename]` serves MP4/MP3 with HTTP 206 byte ranges. `/api/events/stream` pushes live updates over SSE. State lives in an atomic local JSON store, with optional Supabase.
- **Data contract:** every record follows the locked `ClipJob` Zod schema in `src/lib/schema.ts`.
- **Tests:** Vitest suites in `tests/` cover schema, audio match and sync, DSP kernel, render pipeline, HTTP 206, multipart upload, sponsors, tour engine and security.

### Repository layout

- `src/app/` — pages (`/`, `/stage/[stageQr]`, `/war-room`, `/live`) and API routes (`/api/clips`, `/api/supercut`, `/api/media`, `/api/events`, `/api/tracks`, `/api/artists`, `/api/social`, `/api/live-concerts`, and others)
- `src/lib/pipeline/` — audio match, DSP kernel, Gemini analysis, overlays, FFmpeg renderers
- `native/encore-dsp/` — Rust/WASM sync kernel
- `tools/planet-forge/` — offline Rust texture and multiverse generator
- `tools/reveal-studio/` — standalone launch-film generator

---

## Quick Start

### Option 1: Try the Live Hosted App

Open **[https://veilix.club/hackstage-encorecut](https://veilix.club/hackstage-encorecut)**. There is nothing to install: the full working prototype runs in the browser.

### Option 2: Run Locally

**Requirements:** Node.js 20+. FFmpeg is bundled through `ffmpeg-static`. No external API keys are required.

```bash
git clone https://github.com/andrei-r4du/encorecut.git
cd encorecut
npm install
npm run dev
```

Open **http://localhost:3000**. The dev server binds to `0.0.0.0`, so phones on the same Wi-Fi can open it too. `predev` seeds demo media automatically.

```bash
npm run typecheck   # TypeScript check
npm test            # Vitest suite
npm run build       # Production build
npm run seed        # Re-seed demo media manually
```

**Optional keys:** copy `.env.example` to `.env.local` and fill in only what you want to switch from fallback to live. Never commit `.env.local`.

### Optional tools

**Planet-Forge** (Rust toolchain required). It regenerates planet textures into `public/assets/universes`:

```bash
cd tools/planet-forge
cargo run --release -- list     # list universes, planets and warp routes
cargo run --release -- build    # build multi-LOD WebP/KTX2 textures, sprites and manifest
cargo run --release -- studio   # open the local Planet-Forge Studio (default port 4141)
```

KTX2 encoding is skipped unless `ktx` or `toktx` is installed.

**Reveal Studio** renders the 20-second launch film. It writes 16:9 and 9:16 MP4s to `tools/reveal-studio/out/`:

```bash
cd tools/reveal-studio
npm install
npm run render
```
