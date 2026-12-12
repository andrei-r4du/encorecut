import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { buildCueTable, DEFAULT_BPM, DEFAULT_DURATION_SEC, clamp01 } from "./timeline.mjs";

const SAMPLE_RATE = 48000;

// Deterministic PRNG (Mulberry32) so synthesized audio is 100% reproducible
function createRng(seed = 1442026) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Band-limited-ish soft saw wave using additive harmonics
function softSaw(phase, harmonics = 7) {
  let sum = 0;
  for (let h = 1; h <= harmonics; h++) {
    sum += Math.sin(phase * h) / h;
  }
  return sum * 0.56;
}

// Smooth one-pole lowpass filter helper
function createLowpass() {
  let y = 0;
  return (x, cutoffHz) => {
    const clamped = Math.max(40, Math.min(SAMPLE_RATE * 0.45, cutoffHz));
    const rc = 1 / (2 * Math.PI * clamped);
    const dt = 1 / SAMPLE_RATE;
    const alpha = dt / (rc + dt);
    y += alpha * (x - y);
    return y;
  };
}

// Smooth one-pole highpass filter helper
function createHighpass() {
  let prevX = 0;
  let prevY = 0;
  return (x, cutoffHz) => {
    const clamped = Math.max(20, Math.min(SAMPLE_RATE * 0.45, cutoffHz));
    const rc = 1 / (2 * Math.PI * clamped);
    const dt = 1 / SAMPLE_RATE;
    const alpha = rc / (rc + dt);
    const y = alpha * (prevY + x - prevX);
    prevX = x;
    prevY = y;
    return y;
  };
}

// Resonant 2-pole state-variable filter (lowpass + bandpass)
function createSVF() {
  let low = 0;
  let band = 0;
  return (x, cutoffHz, q = 1.2) => {
    const f = 2 * Math.sin((Math.PI * Math.max(40, Math.min(SAMPLE_RATE * 0.42, cutoffHz))) / SAMPLE_RATE);
    const damp = 1 / Math.max(0.5, q);
    low += f * band;
    const high = x - low - damp * band;
    band += f * high;
    return { low, band, high };
  };
}

function softClip(x, drive = 1.25) {
  return Math.tanh(x * drive) / Math.tanh(drive);
}

/**
 * Synthesizes a driving 144 BPM (or custom --bpm) 20.00s stereo electronic reveal soundtrack:
 * - Bars 1-2: Muffled lo-fi concert-mic low-pass filter + tension riser into Beat 9
 * - Beat 9 Drop: Filter snaps wide open into crystal-clear full-range stereo!
 * - Sub-heavy kick, sidechained bass pulse, crisp 16th hi-hats, claps on 2 & 4, kinetic lead pluck
 * - Bars 7-10: Wide cosmic supersaw pad bloom + secondary riser into Beat 25
 * - Beats 41-44: Four 1-beat strobe chord impacts + snare/hat stutter
 * - Beat 45: Cinematic sub-drop slam + shimmering D-minor-9 golden tail fading cleanly at 20.00s
 */
export function synthesizePcmBuffer({ bpm = DEFAULT_BPM, durationSec = DEFAULT_DURATION_SEC } = {}) {
  const totalSamples = Math.round(durationSec * SAMPLE_RATE);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const cues = buildCueTable(bpm, durationSec);
  const rng = createRng(1449901);

  // Pre-generate deterministic white noise buffer for hats/claps/risers/crowd
  const noise = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    noise[i] = rng() * 2 - 1;
  }

  // Filters
  const lofiLpL = createSVF();
  const lofiLpR = createSVF();
  const lofiHpL = createHighpass();
  const lofiHpR = createHighpass();
  const hatHpL = createHighpass();
  const hatHpR = createHighpass();
  const clapBpL = createSVF();
  const clapBpR = createSVF();
  const riserBpL = createSVF();
  const riserBpR = createSVF();
  const crowdBp = createSVF();
  const bassLp = createLowpass();
  const padLpL = createLowpass();
  const padLpR = createLowpass();
  const dcHpL = createHighpass();
  const dcHpR = createHighpass();

  // Ping-pong stereo delay buffer for kinetic pluck & chime (dotted 16th = 0.75 beat)
  const delaySec = (60 / bpm) * 0.75;
  const delaySamples = Math.max(1024, Math.round(delaySec * SAMPLE_RATE));
  const delayBufL = new Float32Array(delaySamples);
  const delayBufR = new Float32Array(delaySamples);
  let delayIdx = 0;

  // Musical progressions in D minor (MIDI note numbers)
  // Bassline 16th-note pattern across 4 beats (1 bar), transposed per bar
  const barBassRoots = [38, 38, 34, 36]; // D2, D2, Bb1, C2
  const bassSteps = [0, 0, 12, 0, 3, 0, 12, 7, 0, 0, 12, 0, 5, 3, 7, 10];
  const arpPattern = [62, 65, 69, 74, 72, 69, 65, 64, 62, 69, 74, 76, 74, 72, 69, 65]; // Dm9 kinetic arp
  const padChords = [
    [50, 57, 60, 64, 65], // Dm9
    [46, 53, 57, 60, 62], // Bbmaj9
    [48, 55, 60, 64, 67], // C6/9
    [45, 52, 57, 60, 64], // Am7
  ];
  const strobeRoots = [50, 53, 55, 57]; // D3, F3, G3, A3

  // Oscillator phase accumulators
  let bassPhase = 0;
  let subPhase = 0;
  let arpPhase = 0;
  let riserOscPhase = 0;
  const padPhasesL = new Float64Array(5);
  const padPhasesR = new Float64Array(5);
  const slamChimePhases = new Float64Array(4);

  const beatsPerSec = bpm / 60;
  const secPerBeat = 60 / bpm;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const beat0 = t * beatsPerSec;
    const beatIdx = Math.floor(beat0);
    const beatPhase = beat0 - beatIdx;
    const barIdx = Math.floor(beatIdx / 4);
    const beatInBar = beatIdx % 4;
    const step16 = Math.floor(beat0 * 4);
    const step16Phase = (beat0 * 4) - step16;
    const step16InBar = step16 % 16;

    const isAct1 = beat0 < cues.dropStart;
    const isDropZone = beat0 >= cues.dropStart && beat0 < cues.logoSlamStart;
    const isSolarZone = beat0 >= cues.solarStart && beat0 < cues.strobe1Start;
    const isStrobeZone = beat0 >= cues.strobe1Start && beat0 < cues.logoSlamStart;
    const isLogoSlam = beat0 >= cues.logoSlamStart;

    // Tiny 35ms breath gap right before Beat 9 drop so the impact slams hard
    const preDropMute =
      beat0 >= cues.dropStart - 0.12 && beat0 < cues.dropStart ? 0.08 : 1.0;

    let mixL = 0;
    let mixR = 0;

    // ---------------------------------------------------------
    // 1. KICK DRUM (4-on-the-floor sub-heavy punch)
    // ---------------------------------------------------------
    const kickActive =
      (beat0 < cues.riserBladeStart) || // Beats 1-6 muffled kick
      (beat0 >= cues.dropStart && beat0 < cues.logoSlamStart); // Beats 9-44 full punch

    let kickSig = 0;
    if (kickActive) {
      const kt = beatPhase * secPerBeat;
      const kickEnv = Math.exp(-kt * 11.5) * clamp01(kt / 0.0018);
      // Fast exponential pitch drop: 175 Hz -> 43 Hz
      const kickFreqIntegral = 43 * kt + (132 / 38) * (1 - Math.exp(-kt * 38));
      const kickBody = Math.sin(2 * Math.PI * kickFreqIntegral) * kickEnv;
      const kickClick = Math.sin(2 * Math.PI * 2400 * kt) * Math.exp(-kt * 190) * 0.32;
      const kickPunch = softClip((kickBody + kickClick) * 1.45, 1.5);
      kickSig = kickPunch * (isAct1 ? 0.72 : 0.92);
    }

    // Extra snare/kick roll during riser into Beat 9 (Beats 7-8)
    if (beat0 >= cues.riserBladeStart && beat0 < cues.dropStart - 0.08) {
      const rProg = clamp01((beat0 - cues.riserBladeStart) / Math.max(0.1, cues.dropStart - cues.riserBladeStart));
      const subdiv = rProg < 0.5 ? 2 : rProg < 0.8 ? 4 : 8;
      const rPhase = (beat0 * subdiv) % 1;
      const rt = (rPhase / subdiv) * secPerBeat;
      const rEnv = Math.exp(-rt * 42);
      const rTone = Math.sin(2 * Math.PI * (185 + rProg * 140) * rt) * rEnv * 0.35;
      const rSnare = noise[i] * rEnv * (0.28 + 0.38 * rProg);
      mixL += (rTone + rSnare) * 0.65;
      mixR += (rTone + rSnare * 0.92) * 0.65;
    }

    // ---------------------------------------------------------
    // 2. SIDECHAINED BASS PULSE (Monophonic sub + stereo grit)
    // ---------------------------------------------------------
    const sidechain = kickActive
      ? 1 - 0.88 * Math.exp(-beatPhase * 8.2)
      : 1.0;

    if (!isLogoSlam) {
      const rootMidi = isStrobeZone
        ? strobeRoots[Math.min(3, Math.max(0, beatIdx - cues.strobe1Start))] - 12
        : barBassRoots[barIdx % barBassRoots.length];
      const semi = isAct1 ? (beatIdx >= cues.notAnymoreStart ? 0 : 0) : bassSteps[step16InBar];
      const bassFreq = midiToFreq(rootMidi + semi);
      bassPhase += (2 * Math.PI * bassFreq) / SAMPLE_RATE;
      subPhase += (2 * Math.PI * midiToFreq(rootMidi)) / SAMPLE_RATE;
      if (bassPhase > 1e6) bassPhase -= 1e6;
      if (subPhase > 1e6) subPhase -= 1e6;

      const noteEnv = isStrobeZone
        ? Math.exp(-beatPhase * 3.8)
        : 0.35 + 0.65 * Math.exp(-step16Phase * 4.5);
      const rawSaw = softSaw(bassPhase, 6) + 0.45 * Math.sin(bassPhase * 2);
      const cutoff = isAct1 ? 380 : isSolarZone ? 1650 : 2100;
      const filtBass = bassLp(rawSaw, cutoff + noteEnv * (isAct1 ? 220 : 1200));
      const subSig = Math.sin(subPhase) * 0.62;

      const bassAmp = (isAct1 ? 0.34 : 0.48) * sidechain * noteEnv * preDropMute;
      const stereoHarm = Math.sin(bassPhase * 3.01) * (isAct1 ? 0.0 : 0.08) * bassAmp;
      mixL += (subSig + filtBass * 0.72) * bassAmp + stereoHarm;
      mixR += (subSig + filtBass * 0.72) * bassAmp - stereoHarm;
    }

    // ---------------------------------------------------------
    // 3. CLAPS ON BEATS 2 & 4 (with multi-tap micro-slap)
    // ---------------------------------------------------------
    if (isDropZone && (beatInBar === 1 || beatInBar === 3 || isStrobeZone)) {
      const ct = beatPhase * secPerBeat;
      // 3 micro-flams at 0ms, 11ms, 22ms + crisp tail
      const tap1 = ct < 0.014 ? Math.exp(-ct * 160) : 0;
      const tap2 = ct >= 0.010 && ct < 0.026 ? Math.exp(-(ct - 0.010) * 150) : 0;
      const tap3 = ct >= 0.020 ? Math.exp(-(ct - 0.020) * 28) : 0;
      const clapEnv = tap1 * 0.75 + tap2 * 0.85 + tap3;
      const snareBody = Math.sin(2 * Math.PI * 215 * ct) * Math.exp(-ct * 35) * 0.28;
      const nL = noise[i];
      const nR = noise[(i + 997) % totalSamples];
      const bpL = clapBpL(nL * clapEnv, 1850, 1.35).band;
      const bpR = clapBpR(nR * clapEnv, 2150, 1.35).band;
      const clapGain = isStrobeZone ? 0.62 : 0.50;
      mixL += (bpL * 1.15 + snareBody) * clapGain;
      mixR += (bpR * 1.15 + snareBody) * clapGain;
    }

    // ---------------------------------------------------------
    // 4. CRISP 16TH HI-HATS (velocity groove + open hat off-beat)
    // ---------------------------------------------------------
    if (isDropZone && !isLogoSlam) {
      const subStep = step16 % 4;
      const isOffbeatOpen = subStep === 2;
      const velTable = [0.42, 0.24, 0.82, 0.34];
      const ht = (step16Phase / 4) * secPerBeat;
      const decay = isOffbeatOpen ? 24 : 78;
      const hEnv = Math.exp(-ht * decay) * velTable[subStep];
      // Add metallic FM shimmer + white noise
      const metal =
        Math.sin(2 * Math.PI * 6410 * t) *
        Math.sin(2 * Math.PI * 9120 * t) * 0.35;
      const hSrcL = (noise[i] + metal) * hEnv;
      const hSrcR = (noise[(i + 2111) % totalSamples] + metal) * hEnv;
      const hL = hatHpL(hSrcL, 7600);
      const hR = hatHpR(hSrcR, 7900);
      const pan = subStep === 1 ? 0.35 : subStep === 3 ? 0.65 : 0.5;
      const hatGain = isStrobeZone ? 0.34 : 0.28;
      mixL += hL * (1 - pan * 0.4) * hatGain;
      mixR += hR * (0.6 + pan * 0.4) * hatGain;
    }

    // ---------------------------------------------------------
    // 5. KINETIC LEAD PLUCK ARP + STEREO PING-PONG DELAY
    // ---------------------------------------------------------
    let pluckSig = 0;
    if (beat0 >= cues.dropStart && beat0 < cues.strobe1Start) {
      const arpMidi = arpPattern[step16InBar];
      const arpFreq = midiToFreq(arpMidi);
      arpPhase += (2 * Math.PI * arpFreq) / SAMPLE_RATE;
      if (arpPhase > 1e6) arpPhase -= 1e6;
      const pEnv = Math.exp(-step16Phase * 6.5) * clamp01(step16Phase / 0.03);
      // Skip a few steps for rhythmic syncopation
      const gate = (step16InBar % 4 === 1) ? 0.25 : 1.0;
      const tone = (softSaw(arpPhase, 4) * 0.6 + Math.sin(arpPhase * 2) * 0.4) * pEnv * gate;
      pluckSig = tone * (isSolarZone ? 0.19 : 0.24) * sidechain;
    }

    // Ping-pong delay line
    const dOutL = delayBufL[delayIdx];
    const dOutR = delayBufR[delayIdx];
    delayBufL[delayIdx] = pluckSig * 0.72 + dOutR * 0.36;
    delayBufR[delayIdx] = pluckSig * 0.28 + dOutL * 0.36;
    delayIdx = (delayIdx + 1) % delaySamples;

    mixL += pluckSig * 0.8 + dOutL * 0.55;
    mixR += pluckSig * 0.8 + dOutR * 0.55;

    // ---------------------------------------------------------
    // 6. COSMIC SUPERSAW PAD BLOOM (Bars 7-10 Solar System + Strobe Chords)
    // ---------------------------------------------------------
    if (isSolarZone || isStrobeZone) {
      const chordIdx = isSolarZone
        ? Math.floor((beat0 - cues.solarStart) / 4) % padChords.length
        : Math.min(3, Math.max(0, beatIdx - cues.strobe1Start));
      const chord = padChords[chordIdx];
      let pL = 0;
      let pR = 0;
      for (let n = 0; n < chord.length; n++) {
        const fBase = midiToFreq(chord[n]);
        const detune = (n - 2) * 0.0038;
        padPhasesL[n] += (2 * Math.PI * fBase * (1 + detune)) / SAMPLE_RATE;
        padPhasesR[n] += (2 * Math.PI * fBase * (1 - detune)) / SAMPLE_RATE;
        if (padPhasesL[n] > 1e6) padPhasesL[n] -= 1e6;
        if (padPhasesR[n] > 1e6) padPhasesR[n] -= 1e6;
        pL += softSaw(padPhasesL[n], 5);
        pR += softSaw(padPhasesR[n], 5);
      }
      const padEnv = isStrobeZone
        ? Math.exp(-beatPhase * 4.8) * 1.25
        : clamp01((beat0 - cues.solarStart) / 1.5) * sidechain;
      const lpCut = isStrobeZone ? 5200 : 3200 + 1800 * sidechain;
      mixL += padLpL(pL * 0.085, lpCut) * padEnv;
      mixR += padLpR(pR * 0.085, lpCut) * padEnv;
    }

    // ---------------------------------------------------------
    // 7. RISERS (Into Beat 9 Drop & Into Beat 25 Solar Blast-Out & Into Beat 41 Strobe)
    // ---------------------------------------------------------
    const riserRanges = [
      { start: cues.riserBladeStart, end: cues.dropStart, gain: 0.44, pitchLo: 180, pitchHi: 1550 },
      { start: cues.solarStart - 2, end: cues.solarStart, gain: 0.34, pitchLo: 260, pitchHi: 1950 },
      { start: cues.strobe1Start - 2, end: cues.strobe1Start, gain: 0.32, pitchLo: 300, pitchHi: 2200 },
    ];
    for (const r of riserRanges) {
      if (beat0 >= r.start && beat0 < r.end) {
        const prog = clamp01((beat0 - r.start) / Math.max(0.05, r.end - r.start));
        const freq = r.pitchLo * Math.pow(r.pitchHi / r.pitchLo, prog * prog);
        riserOscPhase += (2 * Math.PI * freq) / SAMPLE_RATE;
        if (riserOscPhase > 1e6) riserOscPhase -= 1e6;
        const rSaw = softSaw(riserOscPhase, 4) * prog * prog * r.gain * 0.55;
        const sweepCut = 400 + prog * prog * 9500;
        const rNoiseL = riserBpL(noise[i], sweepCut, 2.2).band * prog * r.gain;
        const rNoiseR = riserBpR(noise[(i + 4099) % totalSamples], sweepCut * 1.08, 2.2).band * prog * r.gain;
        mixL += rSaw + rNoiseL;
        mixR += rSaw * 0.96 + rNoiseR;
      }
    }

    // ---------------------------------------------------------
    // 8. IMPACT CRASHES ON BEAT 9 (DROP) & BEAT 25 (SOLAR BLAST)
    // ---------------------------------------------------------
    for (const hitBeat of [cues.dropStart, cues.solarStart]) {
      if (beat0 >= hitBeat && beat0 < hitBeat + 4) {
        const ht = (beat0 - hitBeat) * secPerBeat;
        const crashEnv = Math.exp(-ht * 2.8);
        const subBoom = Math.sin(2 * Math.PI * (65 * ht - 18 * (1 - Math.exp(-ht * 8)))) * Math.exp(-ht * 4.5);
        mixL += (noise[i] * crashEnv * 0.22 + subBoom * 0.32);
        mixR += (noise[(i + 7919) % totalSamples] * crashEnv * 0.22 + subBoom * 0.32);
      }
    }

    // ---------------------------------------------------------
    // 9. BEAT 45 IMPACT SLAM + SHIMMERING GOLDEN TAIL (18.33s -> 20.00s)
    // ---------------------------------------------------------
    if (isLogoSlam) {
      const st = (beat0 - cues.logoSlamStart) * secPerBeat;
      const remaining = Math.max(0, durationSec - t);
      const endFade = clamp01(remaining / 0.35);

      // Massive cinematic sub-drop (95 Hz -> 34 Hz)
      const subIntegral = 34 * st + (61 / 6.5) * (1 - Math.exp(-st * 6.5));
      const slamSub = Math.sin(2 * Math.PI * subIntegral) * Math.exp(-st * 2.1) * 0.78;
      // Crisp transient click + bright crash air
      const slamAir = noise[i] * Math.exp(-st * 7.5) * 0.24;
      const slamAirR = noise[(i + 3571) % totalSamples] * Math.exp(-st * 7.5) * 0.24;

      // Golden resonant Dm9 chime chord (D4, A4, E5, F5)
      const chimeNotes = [62, 69, 76, 77];
      let cL = 0;
      let cR = 0;
      for (let c = 0; c < chimeNotes.length; c++) {
        const f = midiToFreq(chimeNotes[c]);
        slamChimePhases[c] += (2 * Math.PI * f) / SAMPLE_RATE;
        const env = Math.exp(-st * (1.8 + c * 0.35));
        const bell = (Math.sin(slamChimePhases[c]) + 0.32 * Math.sin(slamChimePhases[c] * 2.004)) * env;
        cL += bell * (c % 2 === 0 ? 0.18 : 0.12);
        cR += bell * (c % 2 === 0 ? 0.12 : 0.18);
      }

      mixL += (slamSub + slamAir + cL) * endFade;
      mixR += (slamSub + slamAirR + cR) * endFade;
    }

    // Add kick to master bus
    mixL += kickSig;
    mixR += kickSig;

    // ---------------------------------------------------------
    // 10. BARS 1-2 LO-FI PHONE MIC FILTER -> SNAPS WIDE OPEN ON BEAT 9!
    // ---------------------------------------------------------
    if (isAct1) {
      // Subtle distant blown-out phone mic crowd roar + clipping grit
      const crowd = crowdBp(noise[(i + 131) % totalSamples], 950, 0.9).band * 0.085;
      const rawL = mixL + crowd;
      const rawR = mixR + crowd * 0.95;

      // Phone-mic bandpass (240 Hz - 1050 Hz) with slight blown-out mic crunch
      const crunchedL = softClip(rawL * 1.45, 2.2);
      const crunchedR = softClip(rawR * 1.45, 2.2);

      // Slowly open filter slightly across riser (Beats 7-8) before snapping wide open on Beat 9
      const riserLift = beat0 > cues.riserBladeStart
        ? clamp01((beat0 - cues.riserBladeStart) / Math.max(0.1, cues.dropStart - cues.riserBladeStart)) * 1200
        : 0;
      const lofiCutoff = 820 + riserLift;
      const monoish = 0.5 * (crunchedL + crunchedR);
      const filtL = lofiHpL(lofiLpL(monoish * 0.82 + crunchedL * 0.18, lofiCutoff, 1.35).low, 210);
      const filtR = lofiHpR(lofiLpR(monoish * 0.82 + crunchedR * 0.18, lofiCutoff, 1.35).low, 210);
      mixL = filtL * 0.82;
      mixR = filtR * 0.82;
    }

    // Clean DC block, gentle master saturation, and short 15ms head/tail de-click fades
    const headFade = clamp01(t / 0.015);
    const tailFade = clamp01((durationSec - t) / 0.03);
    const masterGain = 0.88 * headFade * tailFade;
    left[i] = softClip(dcHpL(mixL, 28) * masterGain, 1.15);
    right[i] = softClip(dcHpR(mixR, 28) * masterGain, 1.15);
  }

  // Interleave stereo 16-bit signed little-endian PCM
  const pcm = Buffer.allocUnsafe(totalSamples * 4);
  for (let i = 0; i < totalSamples; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    pcm.writeInt16LE(Math.round(l * 32767), i * 4);
    pcm.writeInt16LE(Math.round(r * 32767), i * 4 + 2);
  }

  return pcm;
}

/**
 * Generates or adapts the 20.00s 48kHz stereo AAC 192k soundtrack file.
 * - Default: synthesizes our 144 BPM (or custom --bpm) DSP track.
 * - With customMusicPath: loads user MP3/WAV/M4A, trims/pads to exact durationSec, applies gentle end fade.
 */
export async function prepareAudioTrack({
  ffmpegPath,
  outputPath,
  bpm = DEFAULT_BPM,
  durationSec = DEFAULT_DURATION_SEC,
  customMusicPath = null,
}) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  if (customMusicPath) {
    const resolved = path.resolve(customMusicPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Custom music file not found: ${resolved}`);
    }
    const fadeStart = Math.max(0, durationSec - 0.35).toFixed(3);
    const args = [
      "-y",
      "-i", resolved,
      "-vn",
      "-af", `apad=whole_dur=${durationSec.toFixed(3)},atrim=0:${durationSec.toFixed(3)},afade=t=out:st=${fadeStart}:d=0.35`,
      "-ar", String(SAMPLE_RATE),
      "-ac", "2",
      "-c:a", "aac",
      "-b:a", "192k",
      outputPath,
    ];
    await runFfmpeg(ffmpegPath, args);
    return { mode: "custom", source: resolved, outputPath, bpm, durationSec };
  }

  const pcm = synthesizePcmBuffer({ bpm, durationSec });
  const args = [
    "-y",
    "-f", "s16le",
    "-ar", String(SAMPLE_RATE),
    "-ac", "2",
    "-i", "pipe:0",
    "-af", "alimiter=limit=0.95:attack=2:release=40",
    "-c:a", "aac",
    "-b:a", "192k",
    "-t", durationSec.toFixed(3),
    outputPath,
  ];
  await runFfmpeg(ffmpegPath, args, pcm);
  return { mode: "synth", source: `synth-${bpm}bpm`, outputPath, bpm, durationSec };
}

function runFfmpeg(ffmpegPath, args, stdinBuffer = null) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg audio failed (exit ${code}):\n${stderr.slice(-1200)}`));
    });
    if (stdinBuffer) {
      proc.stdin.on("error", () => {});
      proc.stdin.end(stdinBuffer);
    } else {
      proc.stdin.end();
    }
  });
}
