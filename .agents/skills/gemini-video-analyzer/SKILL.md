---
name: gemini-video-analyzer
description: Guides multimodal concert video analysis using the @google/genai SDK with gemini-3.8-flash Files API uploads, ACTIVE state polling, flat structured responseJsonSchema outputs, remote file cleanup, and deterministic FFmpeg energy-peak fallback. Don't use for audio fingerprinting or FFmpeg transcoding.
---

# Gemini 3.8 Flash Multimodal Concert Video Analyzer

## 1. SDK & Model Selection
- Strictly use `@google/genai` (`GoogleGenAI`, `Type`, `createUserContent`, `createPartFromUri`). NEVER use `@google/generative-ai`.
- Instantiate `const ai = new GoogleGenAI({});` (uses `process.env.GEMINI_API_KEY`).
- Default model: `const primaryModel = process.env.GEMINI_MODEL || "gemini-3.8-flash";`
- Automatic tier fallback: if `ai.models.generateContent` throws a model-not-found error (`404` / `NOT_FOUND` / `not found`) on `primaryModel`, perform **one** automatic retry with `"gemini-2.5-flash"`.

## 2. Files API Upload & State Polling
1. Upload the raw MP4 concert clip:
   ```ts
   const uploaded = await ai.files.upload({
     file: rawVideoPath,
     config: { mimeType: "video/mp4" },
   });
   ```
2. Poll `ai.files.get({ name: uploaded.name })` every `1500ms` while `fileState.state === "PROCESSING"`:
   - Proceed once `fileState.state === "ACTIVE"`.
   - Abort cleanly and trigger deterministic fallback if `fileState.state === "FAILED"` or total wait exceeds `20_000ms`.
3. Always schedule remote cleanup in a `finally` block (fire-and-forget with safe `.catch(() => {})`):
   ```ts
   void ai.files.delete({ name: uploaded.name }).catch(() => {});
   ```

## 3. Flat Structured `responseJsonSchema`
- Pass `config: { responseMimeType: "application/json", responseJsonSchema: ... }` using `Type` enum from `@google/genai`.
- **Do NOT set a low `maxOutputTokens` cap** (allow full JSON completion).
- Keep the schema flat and strict, returning:
  - `peak_start_sec` (number)
  - `peak_end_sec` (number)
  - `viral_score` (integer `0–100`)
  - `brand_safe` (boolean)
  - `crowd_sentiment` (`"euphoric" | "high_energy" | "chill"`)
  - `detected_sponsors`: array of `{ brand: string, visible_sec: number, confidence: number }` specifically auditing festival partners **Coca-Cola**, **Banca Transilvania**, **eMAG**, **Bumbu**, and **Ursus**, plus any other clearly visible sponsor logo.
  - `kinetic_captions`: array of 3–5 `{ text: string, start_sec: number, end_sec: number, highlight_word: string }`.

## 4. Deterministic Fallback & Caching
When `GEMINI_API_KEY` is unset, polling times out (`> 20s`), or API calls fail:
1. Run `ffprobe` to read real video duration.
2. Run FFmpeg `astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level` to locate the real highest-energy acoustic window (`[peak_start_sec, peak_end_sec]`, clamped to `10–25s` within clip duration).
3. Merge stage-aware sponsor telemetry and timetable chorus lyric cues (`data/stage-timetable.json`) into the exact same structured return shape, and cache deterministic analysis by file SHA-256 hash when appropriate so repeated runs remain fast and predictable.
