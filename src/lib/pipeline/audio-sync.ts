import { spawn } from "node:child_process";
import { resolveFfmpegBinaries } from "@/lib/ffmpeg/binaries";
import {
  assertSafeFfmpegPath,
  FFMPEG_SAFE_PROTOCOL_WHITELIST,
} from "@/lib/ffmpeg/security";
import { getDspKernel, type LagScanner } from "@/lib/pipeline/dsp-kernel";

export type AcousticSyncStatus =
  | "locked"
  | "outside_preview_window"
  | "eq_original"
  | "manual_offset";

export interface AcousticSyncResult {
  matched: boolean;
  status: "locked" | "outside_preview_window";
  /**
   * Studio timestamp corresponding to rawTime = 0:
   * studio_t = raw_t * tempoRatio + studioAtRaw0Sec.
   */
  studioAtRaw0Sec: number;
  recommendedPeakStartSec: number;
  recommendedPeakEndSec: number;
  /** Exact studio seek timestamp corresponding to recommendedPeakStartSec */
  syncOffsetSec: number;
  overlapRawStartSec: number;
  overlapRawEndSec: number;
  overlapDurationSec: number;
  rawDurationSec: number;
  studioDurationSec: number;
  chromaCorrelation: number;
  fluxCorrelation: number;
  combinedScore: number;
  distinctMargin: number;
  zScore: number;
  semitoneShift: number;
  tempoRatio: number;
  confidence: number;
  note: string;
}

interface AudioFeatures {
  /** Flat array of length numFrames * 12 (zero-mean unit-norm chromagram per frame) */
  chroma: Float32Array;
  /** Z-scored positive log-energy onset flux per frame */
  flux: Float32Array;
  numFrames: number;
  hopSec: number;
  durationSec: number;
}

interface LagCandidate {
  semi: number;
  tempoRatio: number;
  lagFrames: number;
  studioAtRaw0Sec: number;
  overlapSec: number;
  chromaCorr: number;
  fluxCorr: number;
  combined: number;
  rankScore: number;
}

const SAMPLE_RATE = 8000;
const HOP_SAMPLES = 400; // 50ms -> 20 Hz frame rate
const WIN_SAMPLES = 1600; // 200ms analysis window

// Precompute Hann window & Goertzel coefficients for MIDI 48..83 (C3..B5)
const HANN_WINDOW = (() => {
  const w = new Float32Array(WIN_SAMPLES);
  for (let i = 0; i < WIN_SAMPLES; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN_SAMPLES - 1));
  }
  return w;
})();

const CHROMA_BINS = (() => {
  const bins: Array<{ pc: number; coeff: number }> = [];
  for (let midi = 48; midi <= 83; midi++) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const k = (WIN_SAMPLES * freq) / SAMPLE_RATE;
    bins.push({
      pc: midi % 12,
      coeff: 2 * Math.cos((2 * Math.PI * k) / WIN_SAMPLES),
    });
  }
  return bins;
})();

const GOERTZEL_COEFFS = Float64Array.from(CHROMA_BINS, (b) => b.coeff);

function decodeMonoPcm8k(filePath: string, timeoutMs = 15_000): Promise<Float32Array> {
  const { ffmpeg } = resolveFfmpegBinaries();
  const safePath = assertSafeFfmpegPath(filePath);
  return new Promise((resolve, reject) => {
    const proc = spawn(
      ffmpeg,
      [
        "-v",
        "quiet",
        "-protocol_whitelist",
        FFMPEG_SAFE_PROTOCOL_WHITELIST,
        "-i",
        safePath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        String(SAMPLE_RATE),
        "-f",
        "f32le",
        "pipe:1",
      ],
      { windowsHide: true, shell: false }
    );

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const maxBytes = 40 * 1024 * 1024; // ~20 minutes of 8kHz mono f32le

    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`PCM decode timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      if (totalBytes + chunk.byteLength <= maxBytes) {
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
      } else {
        // Cap reached: stop FFmpeg instead of letting it decode (and discard) the rest.
        proc.kill("SIGKILL");
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && totalBytes === 0) {
        reject(new Error(`FFmpeg PCM decode failed with code ${code}`));
        return;
      }
      const buf = Buffer.concat(chunks, totalBytes);
      const sampleCount = Math.floor(buf.byteLength / 4);
      // Copy into a fresh, aligned buffer and view it as f32 (little-endian on every
      // platform Node supports) instead of 1 readFloatLE call per sample.
      const aligned = new Uint8Array(sampleCount * 4);
      aligned.set(buf.subarray(0, sampleCount * 4));
      resolve(new Float32Array(aligned.buffer));
    });
  });
}

function extractAudioFeatures(pcm: Float32Array): AudioFeatures {
  const durationSec = pcm.length / SAMPLE_RATE;
  const numFrames = Math.max(0, Math.floor((pcm.length - WIN_SAMPLES) / HOP_SAMPLES) + 1);

  // Rust/WebAssembly kernel (bit-identical to the JS loop below), JS fallback otherwise.
  let chroma: Float32Array | null = null;
  let logEnergy: Float32Array | null = null;
  const kernel = getDspKernel();
  if (kernel) {
    try {
      ({ chroma, logEnergy } = kernel.extract(pcm, numFrames, HANN_WINDOW, GOERTZEL_COEFFS));
    } catch {
      chroma = null;
      logEnergy = null;
    }
  }
  if (!chroma || !logEnergy) {
    ({ chroma, logEnergy } = extractChromaJs(pcm, numFrames));
  }
  return finishFeatures(chroma, logEnergy, numFrames, durationSec);
}

function extractChromaJs(
  pcm: Float32Array,
  numFrames: number
): { chroma: Float32Array; logEnergy: Float32Array } {
  const chroma = new Float32Array(numFrames * 12);
  const logEnergy = new Float32Array(numFrames);
  const windowed = new Float32Array(WIN_SAMPLES);

  for (let f = 0; f < numFrames; f++) {
    const start = f * HOP_SAMPLES;
    let energySum = 0;
    for (let i = 0; i < WIN_SAMPLES; i++) {
      const sample = pcm[start + i];
      energySum += sample * sample;
      windowed[i] = sample * HANN_WINDOW[i];
    }
    logEnergy[f] = Math.log1p(Math.sqrt(energySum / WIN_SAMPLES) * 50);

    const base = f * 12;
    for (let b = 0; b < CHROMA_BINS.length; b++) {
      const { pc, coeff } = CHROMA_BINS[b];
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < WIN_SAMPLES; i++) {
        const s0 = windowed[i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
      chroma[base + pc] += Math.log1p(Math.max(0, power));
    }

    // Zero-mean + L2 normalization per frame -> dot product equals Pearson correlation
    let mean = 0;
    for (let pc = 0; pc < 12; pc++) mean += chroma[base + pc];
    mean /= 12;

    let normSq = 0;
    for (let pc = 0; pc < 12; pc++) {
      const centered = chroma[base + pc] - mean;
      chroma[base + pc] = centered;
      normSq += centered * centered;
    }
    const norm = Math.sqrt(normSq) || 1;
    for (let pc = 0; pc < 12; pc++) {
      chroma[base + pc] /= norm;
    }
  }
  return { chroma, logEnergy };
}

function finishFeatures(
  chroma: Float32Array,
  logEnergy: Float32Array,
  numFrames: number,
  durationSec: number
): AudioFeatures {
  // Positive log-energy derivative (onset flux), z-scored across clip
  const flux = new Float32Array(numFrames);
  let fluxMean = 0;
  for (let f = 1; f < numFrames; f++) {
    const diff = Math.max(0, logEnergy[f] - logEnergy[f - 1]);
    flux[f] = diff;
    fluxMean += diff;
  }
  fluxMean /= Math.max(1, numFrames);

  let fluxVar = 0;
  for (let f = 0; f < numFrames; f++) {
    const d = flux[f] - fluxMean;
    fluxVar += d * d;
  }
  const fluxStd = Math.sqrt(fluxVar / Math.max(1, numFrames)) || 1;
  for (let f = 0; f < numFrames; f++) {
    flux[f] = (flux[f] - fluxMean) / fluxStd;
  }

  return {
    chroma,
    flux,
    numFrames,
    hopSec: HOP_SAMPLES / SAMPLE_RATE,
    durationSec,
  };
}

function evaluateLag(
  raw: AudioFeatures,
  studio: AudioFeatures,
  lagFrames: number,
  semi: number,
  tempoRatio: number,
  minOverlapFrames: number,
  scanner: LagScanner | null = null
): LagCandidate | null {
  const R = raw.numFrames;
  const S = studio.numFrames;
  // studioFrame(r) = Math.round(r * tempoRatio - lagFrames)
  // Valid r satisfies 0 <= r < R and 0 <= r * tempoRatio - lagFrames < S
  const rMin = Math.max(0, Math.ceil(lagFrames / tempoRatio));
  const rMax = Math.min(R, Math.floor((S - 1 + lagFrames) / tempoRatio) + 1);
  const count = rMax - rMin;
  if (count < minOverlapFrames) return null;

  let chromaSum = 0;
  let fluxSum = 0;
  const semiOffset = (semi + 12) % 12;

  if (scanner) {
    const sums = scanner.sums(lagFrames, semi, tempoRatio);
    chromaSum = sums.chromaSum;
    fluxSum = sums.fluxSum;
  } else for (let r = rMin; r < rMax; r++) {
    const s = Math.round(r * tempoRatio - lagFrames);
    if (s < 0 || s >= S) continue;
    const rBase = r * 12;
    const sBase = s * 12;
    let dot = 0;
    for (let pc = 0; pc < 12; pc++) {
      dot += raw.chroma[rBase + pc] * studio.chroma[sBase + ((pc + semiOffset) % 12)];
    }
    chromaSum += dot;
    fluxSum += raw.flux[r] * studio.flux[s];
  }

  const chromaCorr = chromaSum / count;
  const fluxCorr = fluxSum / count;
  const combined = chromaCorr * 0.72 + fluxCorr * 0.28;
  const overlapSec = count * raw.hopSec;
  // Smooth continuous overlap weighting up to maxPossibleOverlap so full-phrase locks
  // outrank partial half-clip chord-loop shifts and noisy short edge spikes
  const maxPossibleOverlap = Math.max(5.0, Math.min(raw.durationSec, studio.durationSec));
  const lengthFactor = Math.pow(
    Math.min(1, overlapSec / maxPossibleOverlap),
    0.16
  );
  const rankScore = combined * lengthFactor;

  return {
    semi,
    tempoRatio,
    lagFrames,
    studioAtRaw0Sec: -lagFrames * raw.hopSec,
    overlapSec,
    chromaCorr,
    fluxCorr,
    combined,
    rankScore,
  };
}

function scanTempoAndShift(
  raw: AudioFeatures,
  studio: AudioFeatures,
  tempoRatios: number[],
  semitones: number[],
  minOverlapFrames: number,
  scanner: LagScanner | null = null
): { best: LagCandidate | null; secondDistinct: LagCandidate | null; mean: number; std: number } {
  const R = raw.numFrames;
  const S = studio.numFrames;
  const isLongStudio = S > 900; // > 45 seconds (e.g. full-length studio WAV/MP3)
  const coarseStep = isLongStudio ? 4 : 1; // 200ms coarse step for full songs, 50ms exact for 30s previews

  const coarseCandidates: LagCandidate[] = [];

  for (const tempoRatio of tempoRatios) {
    const maxLag = Math.floor(R * tempoRatio - minOverlapFrames);
    const minLag = -(S - minOverlapFrames);
    for (const semi of semitones) {
      for (let lag = minLag; lag <= maxLag; lag += coarseStep) {
        const cand = evaluateLag(raw, studio, lag, semi, tempoRatio, minOverlapFrames, scanner);
        if (cand) coarseCandidates.push(cand);
      }
    }
  }

  if (coarseCandidates.length === 0) {
    return { best: null, secondDistinct: null, mean: 0, std: 1 };
  }

  let sum = 0;
  for (const c of coarseCandidates) sum += c.rankScore;
  const mean = sum / coarseCandidates.length;
  let varSum = 0;
  for (const c of coarseCandidates) {
    const d = c.rankScore - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / coarseCandidates.length) || 1;

  coarseCandidates.sort((a, b) => b.rankScore - a.rankScore);

  let finalPool = coarseCandidates;

  // Fine 50ms refinement around top 8 distinct coarse peaks for long studio tracks
  if (coarseStep > 1) {
    const refined: LagCandidate[] = [];
    const seen = new Set<string>();
    const topSeeds: LagCandidate[] = [];
    for (const c of coarseCandidates) {
      if (topSeeds.every((s) => Math.abs(s.studioAtRaw0Sec - c.studioAtRaw0Sec) > 1.2)) {
        topSeeds.push(c);
        if (topSeeds.length >= 8) break;
      }
    }
    for (const seed of topSeeds) {
      for (let dLag = -coarseStep * 2; dLag <= coarseStep * 2; dLag++) {
        const lag = seed.lagFrames + dLag;
        const key = `${seed.tempoRatio}:${seed.semi}:${lag}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const cand = evaluateLag(
          raw,
          studio,
          lag,
          seed.semi,
          seed.tempoRatio,
          minOverlapFrames,
          scanner
        );
        if (cand) refined.push(cand);
      }
    }
    refined.sort((a, b) => b.rankScore - a.rankScore);
    if (refined.length > 0) {
      finalPool = refined;
    }
  }

  let best = finalPool[0] ?? null;
  let secondDistinct =
    best
      ? coarseCandidates.find(
          (c) => Math.abs(c.studioAtRaw0Sec - best.studioAtRaw0Sec) > 1.5
        ) ?? null
      : null;

  // Periodic-hook tie-break: songs with a repeating hook produce near-tied candidates
  // spaced by the hook period, and onset flux is distorted by phone-mic limiting/crushing.
  // Among candidates within a small epsilon of the top rank score, prefer the one that
  // explains the most of the raw clip (largest overlap), then the strongest pitch-class
  // (chroma) correlation — a hook echo covering only a suffix of the raw is strictly less
  // explanatory than an alignment covering the whole clip.
  if (finalPool.length > 1) {
    const topScore = finalPool[0].rankScore;
    const nearTied = finalPool.filter((c) => topScore - c.rankScore <= 0.05);
    if (nearTied.length > 1) {
      nearTied.sort(
        (a, b) =>
          b.overlapSec - a.overlapSec || b.chromaCorr - a.chromaCorr
      );
      const coverageBest = nearTied[0];
      if (coverageBest !== best) {
        best = coverageBest;
        const stillDistinct = coarseCandidates.find(
          (c) => Math.abs(c.studioAtRaw0Sec - best.studioAtRaw0Sec) > 1.5
        );
        if (stillDistinct) secondDistinct = stillDistinct;
      }
    }
  }

  return { best, secondDistinct, mean, std };
}

/**
 * Pure-JS 20 Hz Zero-Mean Chromagram + Beat Onset Flux Cross-Correlator.
 * Accurately recovers linear timestamp alignment between a live concert video's audio
 * and a studio MP3/WAV reference (30s Deezer preview OR full-length master),
 * while detecting when the live video is from a different section of the song than the 30s preview.
 */
export async function alignRawWithStudioPreview(params: {
  rawVideoPath: string;
  studioPreviewPath: string;
  desiredPeakStartSec: number;
  desiredPeakEndSec: number;
}): Promise<AcousticSyncResult> {
  const { rawVideoPath, studioPreviewPath, desiredPeakStartSec, desiredPeakEndSec } = params;

  const [rawPcm, studioPcm] = await Promise.all([
    decodeMonoPcm8k(rawVideoPath),
    decodeMonoPcm8k(studioPreviewPath),
  ]);

  const rawFeat = extractAudioFeatures(rawPcm);
  const studioFeat = extractAudioFeatures(studioPcm);

  const rawDur = Math.max(1, rawFeat.durationSec);
  const studioDur = Math.max(1, studioFeat.durationSec);
  const minOverlapSec = Math.min(5.0, Math.min(rawDur, studioDur) * 0.65);
  const minOverlapFrames = Math.max(20, Math.floor(minOverlapSec / rawFeat.hopSec));

  let scanner: LagScanner | null = null;
  const kernel = getDspKernel();
  if (kernel && rawFeat.numFrames > 0 && studioFeat.numFrames > 0) {
    try {
      scanner = kernel.lagScanner(rawFeat, studioFeat);
    } catch {
      scanner = null;
    }
  }

  let scan: ReturnType<typeof scanTempoAndShift>;
  try {
  // Pass 1: exact studio tempo (1.0) with ±1 semitone live-tuning tolerance
  scan = scanTempoAndShift(rawFeat, studioFeat, [1.0], [-1, 0, 1], minOverlapFrames, scanner);

  // Pass 2: if Pass 1 didn't lock cleanly, check live-band tempo drift (±2% to ±8%)
  const pass1Best = scan.best;
  const pass1Margin =
    pass1Best && scan.secondDistinct
      ? pass1Best.rankScore - scan.secondDistinct.rankScore
      : 0;
  const pass1AlreadyStrong =
    Boolean(pass1Best) &&
    pass1Best!.chromaCorr >= 0.56 &&
    pass1Best!.combined >= 0.52 &&
    pass1Margin >= 0.16;

  if (!pass1AlreadyStrong) {
    const tempoScan = scanTempoAndShift(
      rawFeat,
      studioFeat,
      [0.94, 0.96, 0.98, 1.02, 1.04, 1.06, 1.08],
      [-1, 0, 1],
      minOverlapFrames,
      scanner
    );
    if (
      tempoScan.best &&
      (!pass1Best || tempoScan.best.rankScore > pass1Best.rankScore + 0.03)
    ) {
      scan = tempoScan;
    }
  }

  // Pass 3: Fine 0.005 tempo + ±3 frame lag refinement around best candidate for zero drift
  if (scan.best && scan.best.combined >= 0.42) {
    let refinedBest = scan.best;
    const baseTempo = refinedBest.tempoRatio;
    const baseLag = refinedBest.lagFrames;
    const baseSemi = refinedBest.semi;
    for (let dt = -0.01; dt <= 0.0101; dt += 0.005) {
      const tr = Number((baseTempo + dt).toFixed(4));
      if (tr < 0.9 || tr > 1.12) continue;
      for (let dl = -3; dl <= 3; dl++) {
        const cand = evaluateLag(
          rawFeat,
          studioFeat,
          baseLag + dl,
          baseSemi,
          tr,
          minOverlapFrames,
          scanner
        );
        if (cand && cand.rankScore > refinedBest.rankScore) {
          refinedBest = cand;
        }
      }
    }
    scan = { ...scan, best: refinedBest };
  }
  } finally {
    scanner?.dispose();
  }

  const best = scan.best;
  if (!best) {
    return {
      matched: false,
      status: "outside_preview_window",
      studioAtRaw0Sec: 0,
      recommendedPeakStartSec: Number(Math.max(0, desiredPeakStartSec).toFixed(2)),
      recommendedPeakEndSec: Number(Math.min(rawDur, desiredPeakEndSec).toFixed(2)),
      syncOffsetSec: 0,
      overlapRawStartSec: 0,
      overlapRawEndSec: 0,
      overlapDurationSec: 0,
      rawDurationSec: Number(rawDur.toFixed(2)),
      studioDurationSec: Number(studioDur.toFixed(2)),
      chromaCorrelation: 0,
      fluxCorrelation: 0,
      combinedScore: 0,
      distinctMargin: 0,
      zScore: 0,
      semitoneShift: 0,
      tempoRatio: 1,
      confidence: 0,
      note: "Could not extract enough audio overlap to phase-lock against studio preview.",
    };
  }

  const secondScore = scan.secondDistinct?.rankScore ?? 0;
  const distinctMargin = best.rankScore - secondScore;
  const zScore = (best.rankScore - scan.mean) / scan.std;

  // Valid raw-video overlap range where 0 <= studio_t <= studioDur - 0.15
  const safeStudioEnd = Math.max(1, studioDur - 0.15);
  const overlapRawStart = Math.max(0, -best.studioAtRaw0Sec / best.tempoRatio);
  const overlapRawEnd = Math.min(
    rawDur,
    (safeStudioEnd - best.studioAtRaw0Sec) / best.tempoRatio
  );
  const overlapDur = Math.max(0, overlapRawEnd - overlapRawStart);

  // Calibrated false-positive-resistant lock criteria:
  // - True studio/phone overlaps score chromaCorr >= 0.50+, combined >= 0.46+, distinctMargin >= 0.14+, zScore >= 3.0+
  // - Sustained live stadium concerts on repeating 4-bar chord progressions (e.g. Coldplay, Oasis, Dua Lipa)
  //   score chromaCorr >= 0.47+, combined >= 0.46+ across >= 12s continuous overlap even with small harmonic loop margin
  // - Same-song DIFFERENT sections (e.g. Iris finale vs Iris piano bridge) score chromaCorr ~0.42, combined ~0.39, overlap ~7.5s
  // - Different songs score chromaCorr ~0.21, combined ~0.22, margin ~0.075
  const strongPrimaryLock =
    best.chromaCorr >= 0.52 &&
    best.combined >= 0.47 &&
    distinctMargin >= 0.14 &&
    zScore >= 3.0 &&
    best.overlapSec >= 5.0;

  const noisyConcertLock =
    best.chromaCorr >= 0.46 &&
    best.combined >= 0.44 &&
    distinctMargin >= 0.16 &&
    zScore >= 3.8 &&
    best.overlapSec >= 6.0;

  const sustainedConcertLock =
    best.chromaCorr >= 0.47 &&
    best.combined >= 0.46 &&
    best.overlapSec >= 12.0 &&
    zScore >= 2.0;

  // Head-coverage lock: when the winning alignment explains the raw clip from its very
  // first frame (overlapRawStartSec == 0) with strong pitch-class correlation over a long
  // window, treat it as the true sync. Songs with repeating hooks produce near-tied
  // candidates spaced by the hook period (distinctMargin ~0), so margin cannot be used
  // here; chroma >= 0.55 still keeps different-song / different-section matches out
  // (those score ~0.21 / ~0.42 chroma per calibration below).
  const headCoverageLock =
    best.chromaCorr >= 0.55 &&
    best.combined >= 0.5 &&
    best.overlapSec >= 10.0 &&
    overlapRawStart <= 0.35;

  const matched =
    strongPrimaryLock ||
    noisyConcertLock ||
    sustainedConcertLock ||
    headCoverageLock;

  if (!matched || overlapDur < 4.5) {
    const conf = Number(
      Math.max(0.05, Math.min(0.62, best.combined * 0.9 + Math.max(0, distinctMargin))).toFixed(2)
    );
    return {
      matched: false,
      status: "outside_preview_window",
      studioAtRaw0Sec: Number(best.studioAtRaw0Sec.toFixed(2)),
      recommendedPeakStartSec: Number(Math.max(0, desiredPeakStartSec).toFixed(2)),
      recommendedPeakEndSec: Number(Math.min(rawDur, desiredPeakEndSec).toFixed(2)),
      syncOffsetSec: Number(Math.max(0, best.studioAtRaw0Sec).toFixed(2)),
      overlapRawStartSec: Number(overlapRawStart.toFixed(2)),
      overlapRawEndSec: Number(overlapRawEnd.toFixed(2)),
      overlapDurationSec: Number(overlapDur.toFixed(2)),
      rawDurationSec: Number(rawDur.toFixed(2)),
      studioDurationSec: Number(studioDur.toFixed(2)),
      chromaCorrelation: Number(best.chromaCorr.toFixed(4)),
      fluxCorrelation: Number(best.fluxCorr.toFixed(4)),
      combinedScore: Number(best.combined.toFixed(4)),
      distinctMargin: Number(distinctMargin.toFixed(4)),
      zScore: Number(zScore.toFixed(2)),
      semitoneShift: best.semi,
      tempoRatio: Number(best.tempoRatio.toFixed(4)),
      confidence: conf,
      note: `Your live clip plays a different section of the song than the ${Math.round(studioDur)}s studio preview (sync score ${(best.combined * 100).toFixed(0)}%, margin ${(distinctMargin * 100).toFixed(0)}%). Smart Sync Guard kept your original live performance in perfect lip-sync with 5-band Rescue EQ & -14 LUFS mastering — attach a full studio MP3/WAV in Capture & Upload to studio-swap any section.`,
    };
  }

  // Fit [peakStart, peakEnd] strictly inside [overlapRawStart, overlapRawEnd]
  // while staying as close as possible to Gemini's peak window
  const desiredStart = Math.max(0, Math.min(rawDur - 2, desiredPeakStartSec));
  const desiredEnd = Math.max(desiredStart + 2, Math.min(rawDur, desiredPeakEndSec));
  const desiredCenter = (desiredStart + desiredEnd) / 2;
  const desiredLen = Math.min(28, Math.max(Math.min(10, overlapDur), desiredEnd - desiredStart));
  const finalLen = Math.min(overlapDur, desiredLen);

  let peakStart = desiredCenter - finalLen / 2;
  if (peakStart < overlapRawStart) peakStart = overlapRawStart;
  if (peakStart + finalLen > overlapRawEnd) {
    peakStart = Math.max(overlapRawStart, overlapRawEnd - finalLen);
  }
  const peakEnd = Math.min(overlapRawEnd, peakStart + finalLen);
  const syncOffsetSec = Math.max(
    0,
    Math.min(safeStudioEnd - 1, peakStart * best.tempoRatio + best.studioAtRaw0Sec)
  );

  // Confidence blends the combined score with the distinct margin, but repeating-hook
  // songs structurally drive the margin to ~0 even for a perfect pitch match, so an
  // absolute chroma-correlation term is added for genuinely strong pitch locks.
  const chromaBoost = Math.max(0, best.chromaCorr - 0.52) * 0.5;
  const confidence = Number(
    Math.max(
      0.72,
      Math.min(
        0.99,
        0.55 +
          best.combined * 0.42 +
          Math.min(0.15, distinctMargin * 0.4) +
          chromaBoost
      )
    ).toFixed(2)
  );

  const tempoNote =
    Math.abs(best.tempoRatio - 1) >= 0.01
      ? ` · tempo ${(best.tempoRatio * 100).toFixed(1)}%`
      : "";
  const pitchNote =
    best.semi !== 0 ? ` · ${best.semi > 0 ? "+" : ""}${best.semi} semi` : "";

  return {
    matched: true,
    status: "locked",
    studioAtRaw0Sec: Number(best.studioAtRaw0Sec.toFixed(2)),
    recommendedPeakStartSec: Number(peakStart.toFixed(2)),
    recommendedPeakEndSec: Number(peakEnd.toFixed(2)),
    syncOffsetSec: Number(syncOffsetSec.toFixed(2)),
    overlapRawStartSec: Number(overlapRawStart.toFixed(2)),
    overlapRawEndSec: Number(overlapRawEnd.toFixed(2)),
    overlapDurationSec: Number(overlapDur.toFixed(2)),
    rawDurationSec: Number(rawDur.toFixed(2)),
    studioDurationSec: Number(studioDur.toFixed(2)),
    chromaCorrelation: Number(best.chromaCorr.toFixed(4)),
    fluxCorrelation: Number(best.fluxCorr.toFixed(4)),
    combinedScore: Number(best.combined.toFixed(4)),
    distinctMargin: Number(distinctMargin.toFixed(4)),
    zScore: Number(zScore.toFixed(2)),
    semitoneShift: best.semi,
    tempoRatio: Number(best.tempoRatio.toFixed(4)),
    confidence,
    note: `Acoustic phase-lock confirmed at +${syncOffsetSec.toFixed(2)}s (chroma ${(best.chromaCorr * 100).toFixed(0)}%, ${overlapDur.toFixed(1)}s overlap${tempoNote}${pitchNote}).`,
  };
}

/** Internal hooks for the DSP parity tests (tests/dsp-kernel.test.ts). */
export const __syncInternals = { decodeMonoPcm8k, extractAudioFeatures, evaluateLag };
