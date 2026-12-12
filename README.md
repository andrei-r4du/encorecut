# EncoreCut — 3D Spatial Concert Reel Engine & Live War Room

Zero-app-download, zero-account-required 9:16 vertical concert reel studio and real-time War Room built around an interactive cinema-grade Three.js WebGL Solar System.

## Quick Start for Teammates (Zero API Keys Required)

**Requirements:** Node.js 20+ (FFmpeg & FFprobe are bundled automatically via `ffmpeg-static` / `ffprobe-static`).

```bash
npm install
npm run dev
```

- On first boot, `predev` (`scripts/seed-demo-media.mjs --if-needed`) automatically fetches real keyless 30-second artist previews from Deezer (with offline fallback), renders 24fps animated stage clips, and seeds initial War Room jobs.
- Binds to `0.0.0.0:3000` (override port with `PORT`).
- **Solar System Overview**: `http://127.0.0.1:3000/`
  - `01 CAPTURE & UPLOAD` — One seamless form: upload any MP4/MOV or pick a 1-tap sample stage clip, auto-detect or live-search any song via Deezer, choose `RESCUE & MASTER ORIGINAL` (FFmpeg EQ/compressor/loudnorm/limiter) or `REPLACE WITH STUDIO TRACK` + Crowd Ambience slider, and audition live with `A/B LISTEN`
  - `02 REEL CINEMA` — 9:16 playback with A/B audio audition, TikTok/Reels `870×1360` Safe-Zone HUD, Share/Download, and `object-contain` black-bar fullscreen
  - `03 WAR ROOM` — Live Clips & Multi-Angle Supercut stitching, Approvals Queue & per-artist gates, Sponsors & ROI Simulator, and Fan CRM CSV export
- **Direct Routes**: `/stage/main_stage`, `/stage/arena_stage`, `/stage/side_stage`, `/war-room`.
- **Custom Concert Footage Drop-In**: Place any real concert `.mp4` files in `custom-concert-clips/` and re-run `npm run seed`.

## Verification Commands

```bash
npm run typecheck   # tsc --noEmit
npm test            # Vitest suite (schema, economics, audio match, 24fps motion, FFmpeg 9:16 render, HTTP 206)
npm run build       # Production build
npm start           # Run production server on port 3000
```

## Optional Live Cloud Adapters

Copy `.env.example` to `.env.local` to enable optional cloud services (the app runs 100% locally without any of them):

- `GEMINI_API_KEY` (+ optional `GEMINI_MODEL=gemini-3.8-flash`) — `@google/genai` multimodal drop-window, viral score, kinetic captions & sponsor audit
- `ACRCLOUD_HOST`, `ACRCLOUD_ACCESS_KEY`, `ACRCLOUD_ACCESS_SECRET` — HMAC-SHA1 audio fingerprinting
- `DEEPGRAM_API_KEY` (+ optional `SETLISTFM_API_KEY`) — Nova-3 word-level lyric alignment fallback
- `PEXELS_API_KEY` or `PIXABAY_API_KEY` — Live concert/festival stock video clips cached locally
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` — Postgres persistence & Supabase Realtime (schema in `supabase/migrations/001_encorecut.sql`)
