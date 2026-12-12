/**
 * Shared deterministic timeline math for EncoreCut Reveal Studio.
 * Default: 144 BPM @ 60fps = 25 frames/beat, 48 beats = 12 bars = 1,200 frames = 20.00s.
 * Supports custom --bpm while keeping cuts beat-aligned within the 20.00s runtime.
 */

export const DEFAULT_BPM = 144;
export const DEFAULT_FPS = 60;
export const DEFAULT_DURATION_SEC = 20.0;

export function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1e-6));
  return t * t * (3 - 2 * t);
}

export function easeOutExpo(t) {
  const x = clamp01(t);
  return x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
}

export function easeInExpo(t) {
  const x = clamp01(t);
  return x === 0 ? 0 : Math.pow(2, 10 * (x - 1));
}

export function easeOutCubic(t) {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

export function easeInOutCubic(t) {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutBack(t, overshoot = 1.70158) {
  const x = clamp01(t);
  const c3 = overshoot + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + overshoot * Math.pow(x - 1, 2);
}

export function elasticSnap(t) {
  const x = clamp01(t);
  if (x === 0 || x === 1) return x;
  return Math.pow(2, -11 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3.2)) + 1;
}

/**
 * Build exact beat cue table (0-indexed beat boundaries).
 * At 144 BPM over 20.0s, totalBeats = 48 exactly, so every cue matches the canonical 48-beat script.
 * At custom BPMs, cues snap to nearest integer musical beats so every edit lands on a beat.
 */
export function buildCueTable(bpm = DEFAULT_BPM, durationSec = DEFAULT_DURATION_SEC) {
  const totalBeats = (durationSec * bpm) / 60;
  const mapBeat = (canonicalBeat) => {
    if (Math.abs(bpm - 144) < 1e-6 && Math.abs(durationSec - 20.0) < 1e-6) {
      return canonicalBeat;
    }
    return Math.round((canonicalBeat / 48) * totalBeats);
  };

  return {
    totalBeats,
    // Act 1: Kinetic Hook (Beats 1-8 => 0..8)
    liveShowStart: mapBeat(0),        // Beat 1
    blownOutStart: mapBeat(2),        // Beat 3
    notAnymoreStart: mapBeat(4),      // Beat 5
    riserBladeStart: mapBeat(6),      // Beat 7
    // Act 2: Beat Drop & Product Showcase (Beats 9-24 => 8..24)
    dropStart: mapBeat(8),            // Beat 9 (3.33s @ 144 BPM)
    captureLabStart: mapBeat(10),     // Beat 11
    reelCinemaStart: mapBeat(14),     // Beat 15
    pulseFeedStart: mapBeat(18),      // Beat 19
    warRoomStart: mapBeat(21),        // Beat 22
    // Act 3: Solar System Blast-Out (Beats 25-40 => 24..40)
    solarStart: mapBeat(24),          // Beat 25 (10.00s @ 144 BPM)
    callout5Worlds: mapBeat(25),      // Beat 26
    calloutBrowser: mapBeat(30),      // Beat 31
    calloutZeroApp: mapBeat(35),      // Beat 36
    // Act 4: Strobe Finale & Logo Slam (Beats 41-48 => 40..48)
    strobe1Start: mapBeat(40),        // Beat 41 (16.67s @ 144 BPM) - waveform
    strobe2Start: mapBeat(41),        // Beat 42 - planet close-up
    strobe3Start: mapBeat(42),        // Beat 43 - 9:16 stage
    strobe4Start: mapBeat(43),        // Beat 44 - #D9FF00 volt flash
    logoSlamStart: mapBeat(44),       // Beat 45 (18.33s @ 144 BPM) - Impact Slam
    endBeat: totalBeats,              // Beat 48 end (20.00s)
  };
}

/**
 * Evaluate exact musical & narrative state for a given frame index.
 */
export function evaluateTiming(frameIndex, totalFrames, bpm = DEFAULT_BPM, fps = DEFAULT_FPS) {
  const durationSec = totalFrames / fps;
  const timeSec = frameIndex / fps;
  const beat0 = (timeSec * bpm) / 60;          // 0-indexed continuous beat (0..48)
  const beatIndex = Math.floor(beat0);         // 0..47
  const beatNumber = beatIndex + 1;            // 1..48 (musical 1-indexed)
  const beatPhase = beat0 - beatIndex;         // 0..1 within current beat
  const barIndex = Math.floor(beatIndex / 4);  // 0..11
  const barNumber = barIndex + 1;              // 1..12
  const beatInBar = beatIndex % 4;             // 0, 1, 2, 3
  const halfBeatPhase = (beat0 * 2) % 1;
  const sixteenthPhase = (beat0 * 4) % 1;
  const framesPerBeat = (60 / bpm) * fps;
  const frameInBeat = beatPhase * framesPerBeat;

  const cues = buildCueTable(bpm, durationSec);

  // Beat-reactive envelopes
  const isAct1Muffled = beat0 < cues.dropStart;
  const isPostSlam = beat0 >= cues.logoSlamStart;
  const kickDecay = isPostSlam ? 3.5 : 6.8;
  const kick = Math.exp(-beatPhase * kickDecay);
  const snare = beatInBar === 1 || beatInBar === 3 ? Math.exp(-beatPhase * 8.5) : 0;
  const hat = Math.exp(-sixteenthPhase * 7.5);
  const subPump = 1 - 0.85 * Math.exp(-beatPhase * 5.2); // Sidechain ducking curve!

  // 4-6 frame impact flash right on major beat cuts
  const flashFrames = 5;
  const beatFlash = frameInBeat < flashFrames ? 1 - frameInBeat / flashFrames : 0;

  return {
    frameIndex,
    totalFrames,
    fps,
    bpm,
    durationSec,
    timeSec,
    progress: frameIndex / Math.max(1, totalFrames - 1),
    beat0,
    beatIndex,
    beatNumber,
    beatPhase,
    frameInBeat,
    framesPerBeat,
    barIndex,
    barNumber,
    beatInBar,
    halfBeatPhase,
    sixteenthPhase,
    cues,
    isAct1Muffled,
    isPostSlam,
    kick,
    snare,
    hat,
    subPump,
    beatFlash,
  };
}
