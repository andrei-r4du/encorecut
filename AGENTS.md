# EncoreCut — Workspace Guardrails & Architecture Rules

EncoreCut is a zero-app-download AI concert reel engine and real-time B2B Festival War Room for live concert events.

Every contributor and coding agent operating in this repository MUST follow these non-negotiable guardrails.

---

## 1. Gemini SDK & Multimodal Video Analysis (`@google/genai` ONLY)

- **Strictly use `@google/genai`**:
  - Initialize via `new GoogleGenAI({})` (reads `GEMINI_API_KEY` automatically).
  - Upload concert MP4 files via `ai.files.upload({ file, config: { mimeType: "video/mp4" } })`.
  - Poll `ai.files.get({ name: uploaded.name })` every 1.5s while `state === "PROCESSING"` until `state === "ACTIVE"` (abort cleanly on `state === "FAILED"` or after 20s).
  - Invoke `ai.models.generateContent` using `model: process.env.GEMINI_MODEL || "gemini-3.8-flash"` (with a single automatic retry on `"gemini-2.5-flash"` only if the key tier returns model-not-found).
  - Always request structured output via `responseMimeType: "application/json"` and a clean, flat `responseJsonSchema` built with the `Type` enum from `@google/genai`.
  - Do NOT set a low `maxOutputTokens` cap that can truncate structured JSON.
  - Always clean up uploaded remote files asynchronously via `ai.files.delete({ name: uploaded.name })`.
- **Forbidden legacy SDK**: NEVER install, import, or reference `@google/generative-ai`, `GoogleGenerativeAI`, or `getGenerativeModel`.

---

## 2. Rights-Cleared Studio Audio (Keyless Deezer API — NO Spotify)

- **NEVER call, install, or reference the Spotify Web API** (locked down in 2026).
- Fetch 30-second studio audio previews via the keyless **Deezer Public API** (`https://api.deezer.com/search?q=artist:"..." track:"..."&limit=3`) and cache downloaded MP3s locally under `data/runtime/previews/`.
- Automatically fall back to local seeded 30s studio MP3 previews in `public/seed/previews/` whenever offline, rate-limited, or unmatched.

---

## 3. Locked `ClipJob` Data Contract (`src/lib/schema.ts`)

- All API routes, storage adapters (Supabase & local atomic JSON), SSE broadcasts, and React views MUST conform strictly to the `ClipJob` TypeScript/Zod schema in `src/lib/schema.ts`.
- Top-level keys of every `ClipJob` record are locked to:
  - `job_id`
  - `status` (`"completed" | "needs_review" | "processing" | "failed"`)
  - `fan` (`contact`, `channel`, `ugc_consent`, `stage_qr`)
  - `audio_match` (`artist`, `track_title`, `match_method`, `confidence`, `sync_offset_sec`, `studio_preview_url`)
  - `video_analysis` (`peak_start_sec`, `peak_end_sec`, `viral_score`, `brand_safe`, `detected_sponsors`)
  - `outputs` (`raw_video_url`, `rendered_reel_url`, `artist_approval`, `compute_cost_usd`)
- Any extra UI or pipeline helper metadata MUST live strictly inside an optional `meta` object so the top-level contract remains 100% compliant.

---

## 4. Next.js Native Binaries & Multipart Video Uploads

- `next.config.ts` MUST include:
  ```ts
  serverExternalPackages: ["ffmpeg-static", "ffprobe-static", "@resvg/resvg-js"]
  ```
- **Do NOT add `middleware.ts` or `proxy.ts`** (or `src/middleware.ts` / `src/proxy.ts`) that intercepts, buffers, or truncates multipart video uploads.
- Resolve FFmpeg/FFprobe binaries via `src/lib/ffmpeg/binaries.ts` (prefer executable system `ffmpeg`/`ffprobe` on `PATH`, falling back automatically to `ffmpeg-static` and `ffprobe-static`).
- Never use FFmpeg `drawtext` for text overlays; render 1080×1920 transparent PNG overlays using `satori` + `@resvg/resvg-js` with bundled `@fontsource/space-grotesk` `.woff` bytes and `loadSystemFonts: false`.

---

## 5. HTTP 206 Partial Content Media Streaming

- Serve all local MP4 and MP3 media streams (`/api/media/[bucket]/[filename]`) with full RFC 7233 byte-range support:
  - `Accept-Ranges: bytes`
  - `HTTP 206 Partial Content` when a `Range` header is present
  - Accurate `Content-Range: bytes <start>-<end>/<total>` and `Content-Length` headers
  - Support `HEAD` requests and strict filename sanitization (prevent directory traversal)
- This is mandatory so iOS Safari and Android Chrome HTML5 `<video>` scrubbing and A/B audio timestamp sync work reliably.

---

## 6. No Fake Pipelines & Design Discipline

- Never stub video rendering with fake timers or dead buttons: every fan upload or 1-tap seeded capture MUST run a real server-side FFmpeg 9:16 H.264/AAC render and push live updates to `/war-room`.
- Follow the **Backstage OB-Van & Soundboard** aesthetic: Obsidian Stage Black (`#07080A`), Anodized Gunmetal (`#111318`), Pyro Orange (`#FF5500`), Signal Volt (`#D4FF00`), Timecode Cyan (`#00E5FF`), Review Crimson (`#FF2E54`), Space Grotesk + JetBrains Mono (`tabular-nums`). No purple/indigo AI gradients, no stock avatars, no fake static charts.

---

## 7. Branding, Video Framing & Environment Hygiene

- **Zero Third-Party Festival Branding:** Keep zero visible `"Beach, Please!"` or `"NIBIRU"` branding anywhere in the UI, copy, manifests (`public/assets/universes/manifest.json`), or generated assets.
- **Video & Fullscreen Framing:** Every `<video>` element—including all `:fullscreen` / `::-webkit-full-screen` states—MUST use `object-contain` on a solid `#000000` background so portrait 9:16 and landscape clips never crop or letterbox with non-black bars.
- **Environment Secrets:** Always keep `.env.local` untouched and untracked by Git; never stage, commit, overwrite, or expose secrets from `.env.local`.

---

## 8. Default Workflow with Claude Code (MCP)

When the `claude-code` MCP server (`~/.gemini/config/mcp_config.json`) is connected, follow this default division of labor for EncoreCut:

- **Delegate to Claude Code (`Agent` / `claude -p`):**
  - Offline Rust asset engine (`tools/planet-forge/**`)
  - Backend API routes (`src/app/api/**`) and Zod schemas (`src/lib/schema.ts`, etc.)
  - Automated unit/integration test suites
  - Strict GPU/VRAM memory-leak audits and pre-commit diff reviews
  - When running in parallel with Antigravity, isolate Claude Code in a separate git worktree (`EnterWorktree`) or strictly non-overlapping file scopes so edits never collide.
- **Keep in Antigravity:**
  - 3D lighting, material/shader & visual polish (`SolarSystemNav.tsx`, orbital staging)
  - HUD/UI components and responsive layouts
  - Live `/browser` interactive QA, FPS checks, and desktop (`1440×900`) / mobile (`390×844`) screenshot verification

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
