import { ENCORE_DSP_WASM_BASE64 } from "@/lib/pipeline/encore-dsp-wasm";

/**
 * Loader for the Rust/WebAssembly acoustic-sync kernel (native/encore-dsp).
 *
 * The kernel is a bit-exact port of the hot loops in audio-sync.ts, so switching backends
 * never changes a sync result — it only makes it faster. Any problem (no WebAssembly,
 * instantiation error, allocation failure) silently falls back to the pure-JS path.
 * Force the JS path with ENCORE_DSP=js.
 */

interface DspExports {
  memory: WebAssembly.Memory;
  dsp_alloc(bytes: number): number;
  dsp_free(ptr: number, bytes: number): void;
  dsp_extract_features(
    pcm: number,
    n: number,
    hann: number,
    coeffs: number,
    chroma: number,
    logEnergy: number
  ): number;
  dsp_lag_sums(
    rawChroma: number,
    rawFlux: number,
    rawFrames: number,
    studioChroma: number,
    studioFlux: number,
    studioFrames: number,
    lagFrames: number,
    semi: number,
    tempoRatio: number,
    out: number
  ): number;
}

export interface LagSums {
  count: number;
  chromaSum: number;
  fluxSum: number;
}

export interface LagScanner {
  sums(lagFrames: number, semi: number, tempoRatio: number): LagSums;
  dispose(): void;
}

export interface DspKernel {
  /** `hann` (1600 f32) and `coeffs` (36 f64) are the analysis tables of audio-sync.ts. */
  extract(
    pcm: Float32Array,
    numFrames: number,
    hann: Float32Array,
    coeffs: Float64Array
  ): { chroma: Float32Array; logEnergy: Float32Array };
  lagScanner(
    raw: { chroma: Float32Array; flux: Float32Array; numFrames: number },
    studio: { chroma: Float32Array; flux: Float32Array; numFrames: number }
  ): LagScanner;
}

let cached: DspKernel | null | undefined;
let forced: "js" | "wasm" | null = null;

/** Test hook: force a backend ("js" disables the kernel). */
export function __setDspBackend(mode: "js" | "wasm" | null): void {
  forced = mode;
}

export function getDspKernel(): DspKernel | null {
  if (forced === "js") return null;
  if (forced === null && (process.env.ENCORE_DSP || "").toLowerCase() === "js") return null;
  if (cached !== undefined) return cached;
  try {
    cached = createKernel();
  } catch (err) {
    console.warn("[encore-dsp] WebAssembly kernel unavailable, using JS:", (err as Error).message);
    cached = null;
  }
  return cached;
}

function createKernel(): DspKernel {
  const bytes = Buffer.from(ENCORE_DSP_WASM_BASE64, "base64");
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
  const x = instance.exports as unknown as DspExports;

  const alloc = (n: number): number => {
    const p = x.dsp_alloc(n) >>> 0;
    if (!p) throw new Error(`encore-dsp: allocation of ${n} bytes failed`);
    return p;
  };
  // Views must be created after every allocation (memory growth detaches old buffers).
  const f32 = (ptr: number, len: number) => new Float32Array(x.memory.buffer, ptr, len);
  const f64 = (ptr: number, len: number) => new Float64Array(x.memory.buffer, ptr, len);

  // The analysis tables are copied into wasm memory once and reused while the caller keeps
  // passing the same (constant) arrays.
  const HANN_LEN = 1600;
  const COEFF_LEN = 36;
  const hannPtr = alloc(HANN_LEN * 4);
  const coeffPtr = alloc(COEFF_LEN * 8);
  let tablesFrom: [Float32Array, Float64Array] | null = null;
  const useTables = (hann: Float32Array, coeffs: Float64Array) => {
    if (tablesFrom && tablesFrom[0] === hann && tablesFrom[1] === coeffs) return;
    if (hann.length !== HANN_LEN || coeffs.length !== COEFF_LEN) {
      throw new Error("encore-dsp: unexpected analysis table size");
    }
    f32(hannPtr, HANN_LEN).set(hann);
    f64(coeffPtr, COEFF_LEN).set(coeffs);
    tablesFrom = [hann, coeffs];
  };

  return {
    extract(pcm, numFrames, hann, coeffs) {
      useTables(hann, coeffs);
      if (numFrames <= 0) {
        return { chroma: new Float32Array(0), logEnergy: new Float32Array(0) };
      }
      const pcmBytes = pcm.length * 4;
      const chromaBytes = numFrames * 12 * 4;
      const energyBytes = numFrames * 4;
      const pcmPtr = alloc(pcmBytes);
      let chromaPtr = 0;
      let energyPtr = 0;
      try {
        chromaPtr = alloc(chromaBytes);
        energyPtr = alloc(energyBytes);
        f32(pcmPtr, pcm.length).set(pcm);
        const frames = x.dsp_extract_features(pcmPtr, pcm.length, hannPtr, coeffPtr, chromaPtr, energyPtr);
        if (frames !== numFrames) throw new Error(`encore-dsp: frame mismatch ${frames} != ${numFrames}`);
        return {
          chroma: f32(chromaPtr, numFrames * 12).slice(),
          logEnergy: f32(energyPtr, numFrames).slice(),
        };
      } finally {
        x.dsp_free(pcmPtr, pcmBytes);
        if (chromaPtr) x.dsp_free(chromaPtr, chromaBytes);
        if (energyPtr) x.dsp_free(energyPtr, energyBytes);
      }
    },

    lagScanner(raw, studio) {
      const blocks: Array<[number, number]> = [];
      const put = (data: Float32Array): number => {
        const n = Math.max(4, data.length * 4);
        const p = alloc(n);
        blocks.push([p, n]);
        f32(p, data.length).set(data);
        return p;
      };
      let disposed = false;
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        for (const [p, n] of blocks) x.dsp_free(p, n);
      };
      try {
        const rc = put(raw.chroma);
        const rf = put(raw.flux);
        const sc = put(studio.chroma);
        const sf = put(studio.flux);
        const out = alloc(16);
        blocks.push([out, 16]);
        const result: LagSums = { count: 0, chromaSum: 0, fluxSum: 0 };
        return {
          sums(lagFrames, semi, tempoRatio) {
            result.count = x.dsp_lag_sums(
              rc, rf, raw.numFrames, sc, sf, studio.numFrames, lagFrames, semi, tempoRatio, out
            );
            const o = f64(out, 2);
            result.chromaSum = o[0];
            result.fluxSum = o[1];
            return result;
          },
          dispose,
        };
      } catch (err) {
        dispose();
        throw err;
      }
    },
  };
}
