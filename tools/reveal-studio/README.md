# EncoreCut Reveal Studio

Standalone, Apple-launch-style ("Don't Blink") 20.0-second motion graphic generator for EncoreCut. Renders beat-synced `1920x1080` (16:9) and `1080x1920` (9:16) promo videos at `60fps`, complete with a synthesized `144 BPM` stereo electronic soundtrack and an 8-frame visual storyboard.

## Quick Start

```bash
cd tools/reveal-studio
npm install
npm run render
```

### Outputs
- `out/encorecut-reveal-16x9.mp4` (`1920x1080`, `60fps`, `20.00s`, H.264 `yuv420p` + AAC `192k`)
- `out/encorecut-reveal-9x16.mp4` (`1080x1920`, `60fps`, `20.00s`, H.264 `yuv420p` + AAC `192k`)
- `out/storyboard.png` (8-frame annotated contact sheet)

## Re-Render with Custom Music & BPM

Drop in any MP3/WAV/M4A track and sync the visual beat grid to your song's tempo in one command:

```bash
node src/cli.mjs --music /path/to/track.mp3 --bpm 128
```

### CLI Options
- `--format <16x9|9x16|both>` — Choose which aspect ratio(s) to render (default: `both`).
- `--music <audio-path>` — Supply a custom MP3/WAV/M4A audio file (auto-trimmed/padded to `20.00s` with a clean fade-out).
- `--bpm <number>` — Set visual beat-grid tempo in BPM (default: `144`).
- `--out <dir>` — Custom output directory (default: `tools/reveal-studio/out`).
- `--storyboard-only` — Only export `out/storyboard.png`.
- `--audio-only` — Only generate the synthesized AAC soundtrack.
- `--verify-only` — Validate existing MP4 files with `ffprobe`.
- `--keep-audio` — Retain the standalone `.m4a` soundtrack alongside the rendered MP4s.
