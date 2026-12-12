import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { __syncInternals as I, alignRawWithStudioPreview } from "@/lib/pipeline/audio-sync";
import { __setDspBackend, getDspKernel } from "@/lib/pipeline/dsp-kernel";

/**
 * The Rust/WebAssembly kernel (native/encore-dsp) must be a drop-in, bit-identical
 * replacement for the JS loops in audio-sync.ts: same features, same lag sums, same
 * final sync decisions.
 */

function synth(seconds: number, seed: number): Float32Array {
  const sr = 8000;
  const out = new Float32Array(Math.round(seconds * sr));
  let x = seed;
  const rand = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  const chords = [261.63, 329.63, 392.0, 440.0, 349.23, 293.66];
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const bar = Math.floor(t / 0.5) % chords.length;
    const f = chords[bar];
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 2 * t);
    out[i] = 0.4 * env * Math.sin(2 * Math.PI * f * t) + 0.2 * Math.sin(2 * Math.PI * f * 1.5 * t) + 0.05 * rand();
  }
  return out;
}

const bitsEqual = (a: Float32Array, b: Float32Array) =>
  a.length === b.length &&
  Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

afterEach(() => __setDspBackend(null));

describe("Rust/WebAssembly DSP kernel parity", () => {
  it("loads the embedded WebAssembly kernel", () => {
    __setDspBackend("wasm");
    expect(getDspKernel()).not.toBeNull();
  });

  it("extracts bit-identical chroma + flux features", () => {
    for (const [secs, seed] of [[0.1, 1], [0.2, 2], [0.25, 3], [3.7, 4], [14, 5], [31, 6]] as const) {
      const pcm = synth(secs, seed);
      __setDspBackend("js");
      const js = I.extractAudioFeatures(pcm);
      __setDspBackend("wasm");
      const wasm = I.extractAudioFeatures(pcm);
      expect(wasm.numFrames).toBe(js.numFrames);
      expect(bitsEqual(wasm.chroma, js.chroma)).toBe(true);
      expect(bitsEqual(wasm.flux, js.flux)).toBe(true);
    }
  });

  it("computes bit-identical lag correlations across tempo, semitone and lag", () => {
    __setDspBackend("js");
    const raw = I.extractAudioFeatures(synth(9, 7));
    const studio = I.extractAudioFeatures(synth(30, 8));
    __setDspBackend("wasm");
    const scanner = getDspKernel()!.lagScanner(raw, studio);
    try {
      for (const tempo of [0.94, 0.995, 1, 1.03, 1.08]) {
        for (const semi of [-1, 0, 1]) {
          for (let lag = -studio.numFrames; lag <= raw.numFrames + 5; lag += 7) {
            const js = I.evaluateLag(raw, studio, lag, semi, tempo, 20, null);
            const wasm = I.evaluateLag(raw, studio, lag, semi, tempo, 20, scanner);
            expect(wasm).toEqual(js);
          }
        }
      }
    } finally {
      scanner.dispose();
    }
  });

  it("returns the same sync decision on seeded concert clips", async () => {
    const clip = (p: string) => path.join(process.cwd(), "public", "seed", p);
    for (const name of ["dua-lipa-houdini", "coldplay-viva-la-vida"]) {
      const params = {
        rawVideoPath: clip(`raw/${name}-raw.mp4`),
        studioPreviewPath: clip(`previews/${name}.mp3`),
        desiredPeakStartSec: 1.5,
        desiredPeakEndSec: 20,
      };
      __setDspBackend("js");
      const js = await alignRawWithStudioPreview(params);
      __setDspBackend("wasm");
      const wasm = await alignRawWithStudioPreview(params);
      expect(wasm).toEqual(js);
    }
  }, 60_000);
});
