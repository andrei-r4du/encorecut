import {
  DEFAULT_BPM,
  DEFAULT_FPS,
  clamp01,
  lerp,
  smoothstep,
  easeOutExpo,
  easeInExpo,
  easeOutCubic,
  easeInOutCubic,
  easeOutBack,
  elasticSnap,
  evaluateTiming,
} from "/shared/timeline.mjs";

// ============================================================================
// PALETTE & DESIGN TOKENS (Backstage OB-Van + Apple Launch Kinetic Aesthetic)
// ============================================================================
const COLORS = {
  obsidian: "#07070A",
  gunmetal: "#111318",
  panel: "#171A22",
  border: "rgba(247, 247, 242, 0.14)",
  volt: "#D9FF00",
  bone: "#F7F7F2",
  cyan: "#00E5FF",
  coral: "#FF4D1C",
  crimson: "#FF2E54",
  goldCore: "#FFF3DC",
  goldMid: "#FFD68A",
  goldWarm: "#FF9F38",
  muted: "rgba(247, 247, 242, 0.56)",
};

const PLANET_SPEC = [
  {
    num: "01",
    id: "capture",
    label: "01 CAPTURE",
    sub: "DROP & SYNC",
    accent: "#5EB6FF",
    orbitIndex: 0,
    radiusFactor: 0.31,
    baseAngle: -2.42,
    speed: 0.20,
    sizeScale: 1.12,
    hasRings: false,
  },
  {
    num: "02",
    id: "cinema",
    label: "02 REEL CINEMA",
    sub: "9:16 STAGE",
    accent: "#F0BA82",
    orbitIndex: 1,
    radiusFactor: 0.44,
    baseAngle: -0.58,
    speed: 0.16,
    sizeScale: 1.44,
    hasRings: true,
  },
  {
    num: "03",
    id: "war-room",
    label: "03 WAR ROOM",
    sub: "SUPERCUT OPS",
    accent: "#FF6A3D",
    orbitIndex: 2,
    radiusFactor: 0.57,
    baseAngle: 0.78,
    speed: 0.135,
    sizeScale: 1.02,
    hasRings: false,
  },
  {
    num: "04",
    id: "feed",
    label: "04 PULSE FEED",
    sub: "FAN REELS",
    accent: "#00E5FF",
    orbitIndex: 3,
    radiusFactor: 0.70,
    baseAngle: 2.28,
    speed: 0.11,
    sizeScale: 1.50,
    hasRings: true,
  },
  {
    num: "05",
    id: "audio-lab",
    label: "05 AUDIO LAB",
    sub: "STUDIO MASTER",
    accent: "#00E5FF",
    orbitIndex: 4,
    radiusFactor: 0.83,
    baseAngle: -3.02,
    speed: 0.095,
    sizeScale: 1.10,
    hasRings: false,
  },
];

// Deterministic hash for stars, waveforms, sparks, grain
function hash1(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

// Pre-generated starfield (deterministic)
const STARFIELD = Array.from({ length: 280 }, (_, i) => ({
  x: hash1(i * 3.1 + 1),
  y: hash1(i * 7.3 + 2),
  z: 0.25 + hash1(i * 11.7 + 3) * 0.75,
  r: 0.7 + hash1(i * 17.9 + 4) * 2.1,
  twinklePhase: hash1(i * 23.3 + 5) * Math.PI * 2,
  tint:
    i % 11 === 0
      ? COLORS.cyan
      : i % 13 === 0
      ? COLORS.goldMid
      : i % 19 === 0
      ? COLORS.volt
      : COLORS.bone,
}));

// Global engine state
const state = {
  width: 1920,
  height: 1080,
  bpm: DEFAULT_BPM,
  fps: DEFAULT_FPS,
  canvas: null,
  ctx: null,
  planets: {},
  manifest: null,
  ready: false,
};

// ============================================================================
// DRAWING HELPERS
// ============================================================================
function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawDisplayText(ctx, text, x, y, {
  size = 120,
  color = COLORS.bone,
  align = "center",
  baseline = "middle",
  tracking = "-0.04em",
  heavy = true,
  shadowColor = null,
  shadowBlur = 0,
} = {}) {
  ctx.save();
  ctx.font = `800 ${size}px "Space Grotesk", sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  if ("letterSpacing" in ctx) ctx.letterSpacing = tracking;
  if (shadowColor && shadowBlur > 0) {
    ctx.shadowColor = shadowColor;
    ctx.shadowBlur = shadowBlur;
  }
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  if (heavy) {
    ctx.lineWidth = Math.max(1.2, size * 0.017);
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.strokeText(text, x, y);
  }
  ctx.restore();
}

function drawMonoText(ctx, text, x, y, {
  size = 18,
  weight = 700,
  color = COLORS.bone,
  align = "left",
  baseline = "middle",
  tracking = "0.12em",
} = {}) {
  ctx.save();
  ctx.font = `${weight} ${size}px "JetBrains Mono", monospace`;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  if ("letterSpacing" in ctx) ctx.letterSpacing = tracking;
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawPill(ctx, x, y, text, {
  bg = "rgba(17, 19, 24, 0.88)",
  border = "rgba(247, 247, 242, 0.22)",
  textColor = COLORS.bone,
  dotColor = null,
  fontSize = 18,
  padX = 20,
  padY = 10,
  align = "center",
  glowColor = null,
} = {}) {
  ctx.save();
  ctx.font = `700 ${fontSize}px "JetBrains Mono", monospace`;
  if ("letterSpacing" in ctx) ctx.letterSpacing = "0.10em";
  const tw = ctx.measureText(text).width;
  const dotSpace = dotColor ? fontSize * 1.15 : 0;
  const w = tw + padX * 2 + dotSpace;
  const h = fontSize + padY * 2;
  const px = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
  const py = y - h / 2;

  if (glowColor) {
    ctx.shadowColor = glowColor;
    ctx.shadowBlur = 24;
  }
  roundRectPath(ctx, px, py, w, h, h / 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.shadowBlur = 0;

  if (border) {
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = border;
    ctx.stroke();
  }

  let tx = px + padX;
  if (dotColor) {
    ctx.beginPath();
    ctx.arc(tx + fontSize * 0.28, y, fontSize * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();
    tx += dotSpace;
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = textColor;
  ctx.fillText(text, tx, y + 0.5);
  ctx.restore();
  return { width: w, height: h, x: px, y: py };
}

function drawRadialGlow(ctx, cx, cy, r, stops) {
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  for (const [offset, color] of stops) {
    g.addColorStop(offset, color);
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
}

function drawGridBackground(ctx, w, h, opacity = 0.06, accent = COLORS.bone, spacing = 80) {
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = opacity;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = spacing / 2; x < w; x += spacing) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let y = spacing / 2; y < h; y += spacing) {
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawVignette(ctx, w, h, strength = 0.55) {
  const r = Math.hypot(w, h) * 0.56;
  const g = ctx.createRadialGradient(w / 2, h / 2, r * 0.35, w / 2, h / 2, r);
  g.addColorStop(0, "rgba(7,7,10,0)");
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawMotionStreaks(ctx, w, h, progress, direction = "left", color = COLORS.cyan) {
  const intensity = Math.sin(clamp01(progress) * Math.PI);
  if (intensity < 0.02) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const count = 26;
  for (let i = 0; i < count; i++) {
    const lane = hash1(i * 19.3 + 4);
    const len = (direction === "left" || direction === "right" ? w : h) * (0.28 + 0.45 * hash1(i * 7.1));
    const thick = 1.5 + hash1(i * 11.9) * 4.5;
    ctx.fillStyle = i % 3 === 0 ? COLORS.volt : i % 3 === 1 ? color : COLORS.coral;
    ctx.globalAlpha = intensity * (0.14 + 0.25 * hash1(i * 3.7));
    if (direction === "left" || direction === "right") {
      const y = lane * h;
      const xStart = direction === "left" ? w * (1 - progress * 1.4) : w * (progress * 1.4 - 0.4);
      ctx.fillRect(xStart - len * 0.5, y, len, thick);
    } else {
      const x = lane * w;
      const yStart = h * (1 - progress * 1.4);
      ctx.fillRect(x, yStart - len * 0.5, thick, len);
    }
  }
  ctx.restore();
}

/**
 * Draws an authentic, animated live concert stage canvas inside a viewport.
 * Strictly frames the 9:16 stage visual with solid #000000 black background (object-contain discipline).
 */
function drawConcertStageVisual(ctx, x, y, w, h, timing, {
  variant = 0,
  mastered = true,
  intensity = 1,
} = {}) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Solid #000000 stage backdrop (object-contain invariant)
  ctx.fillStyle = "#000000";
  ctx.fillRect(x, y, w, h);

  const cx = x + w * 0.5;
  const stageY = y + h * 0.66;
  const t = timing.timeSec;
  const kick = timing.kick;

  // Color theme per concert clip variant
  const themes = [
    { beamA: COLORS.cyan, beamB: COLORS.coral, haze: "#102838", accent: COLORS.volt },
    { beamA: COLORS.coral, beamB: COLORS.goldMid, haze: "#33140A", accent: COLORS.volt },
    { beamA: COLORS.volt, beamB: COLORS.cyan, haze: "#122618", accent: COLORS.cyan },
    { beamA: COLORS.crimson, beamB: COLORS.cyan, haze: "#2A0C18", accent: COLORS.volt },
  ];
  const theme = themes[variant % themes.length];

  // Atmospheric stage haze
  const hazeGrad = ctx.createLinearGradient(x, y, x, y + h);
  hazeGrad.addColorStop(0, "#030407");
  hazeGrad.addColorStop(0.5, theme.haze);
  hazeGrad.addColorStop(0.74, "#0B0D12");
  hazeGrad.addColorStop(1, "#000000");
  ctx.fillStyle = hazeGrad;
  ctx.fillRect(x, y, w, h);

  // Overhead truss LED rig
  const trussY = y + h * 0.11;
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = Math.max(1.5, w * 0.004);
  ctx.beginPath();
  ctx.moveTo(x + w * 0.08, trussY);
  ctx.lineTo(x + w * 0.92, trussY);
  ctx.stroke();

  // Sweeping arena volumetric spotlight beams
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const beamCount = 6;
  for (let b = 0; b < beamCount; b++) {
    const bx = x + w * (0.14 + (b / (beamCount - 1)) * 0.72);
    const sweep = Math.sin(t * (2.1 + b * 0.35) + variant * 1.7 + b * 1.1) * 0.42;
    const beamAngle = Math.PI / 2 + sweep;
    const beamLen = h * 0.85;
    const spread = w * (0.11 + kick * 0.04);
    const tipX = bx + Math.cos(beamAngle) * beamLen;
    const tipY = trussY + Math.sin(beamAngle) * beamLen;

    const beamColor = b % 2 === 0 ? theme.beamA : theme.beamB;
    const g = ctx.createLinearGradient(bx, trussY, tipX, tipY);
    g.addColorStop(0, beamColor);
    g.addColorStop(0.55, beamColor + "33");
    g.addColorStop(1, "rgba(0,0,0,0)");

    ctx.globalAlpha = (mastered ? 0.36 : 0.22) * intensity * (0.75 + 0.35 * kick);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(bx - 3, trussY);
    ctx.lineTo(bx + 3, trussY);
    ctx.lineTo(tipX + spread, tipY);
    ctx.lineTo(tipX - spread, tipY);
    ctx.closePath();
    ctx.fill();

    // Truss bulb flare
    ctx.globalAlpha = 0.85 * intensity;
    drawRadialGlow(ctx, bx, trussY, w * 0.035 * (0.9 + kick * 0.35), [
      [0, "#FFFFFF"],
      [0.35, beamColor],
      [1, "rgba(0,0,0,0)"],
    ]);
  }

  // Stage LED wall backlight bloom behind artist
  const bloomR = w * (0.42 + kick * 0.14);
  ctx.globalAlpha = (mastered ? 0.65 : 0.40) * intensity;
  drawRadialGlow(ctx, cx, stageY - h * 0.06, bloomR, [
    [0, mastered ? COLORS.goldCore : "#FF5577"],
    [0.25, theme.beamA + "AA"],
    [0.65, theme.beamB + "33"],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Pyro / confetti light sparks on kick
  for (let s = 0; s < 22; s++) {
    const sx = x + hash1(s * 5.3 + variant * 13) * w;
    const sy = y + ((hash1(s * 9.7 + variant) + t * 0.18 * (0.5 + hash1(s))) % 0.72) * h + h * 0.08;
    const sr = (1.2 + hash1(s * 2.9) * 2.5) * (0.8 + kick * 0.5);
    ctx.globalAlpha = (0.35 + 0.55 * hash1(s + Math.floor(t * 10))) * intensity;
    ctx.fillStyle = s % 3 === 0 ? COLORS.volt : s % 3 === 1 ? COLORS.goldMid : COLORS.cyan;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Stage deck glow line
  ctx.fillStyle = theme.accent;
  ctx.globalAlpha = 0.72 + 0.28 * kick;
  ctx.fillRect(x + w * 0.08, stageY, w * 0.84, Math.max(2, h * 0.004));
  ctx.globalAlpha = 1;

  // Performer silhouette on stage riser (dynamic bounce with kick)
  const bounce = kick * h * 0.012;
  const pH = h * 0.17;
  const pX = cx + Math.sin(t * 2.8 + variant) * w * 0.03;
  const pY = stageY - bounce;
  ctx.fillStyle = "#040507";
  // Torso + legs
  ctx.beginPath();
  ctx.moveTo(pX - pH * 0.13, pY);
  ctx.lineTo(pX - pH * 0.09, pY - pH * 0.55);
  ctx.lineTo(pX - pH * 0.28, pY - pH * 0.84); // Raised arm holding mic
  ctx.lineTo(pX - pH * 0.22, pY - pH * 0.88);
  ctx.lineTo(pX - pH * 0.05, pY - pH * 0.68);
  ctx.lineTo(pX + pH * 0.06, pY - pH * 0.68);
  ctx.lineTo(pX + pH * 0.24, pY - pH * 0.92); // Raised hype hand
  ctx.lineTo(pX + pH * 0.29, pY - pH * 0.87);
  ctx.lineTo(pX + pH * 0.11, pY - pH * 0.54);
  ctx.lineTo(pX + pH * 0.14, pY);
  ctx.lineTo(pX + pH * 0.04, pY);
  ctx.lineTo(pX, pY - pH * 0.28);
  ctx.lineTo(pX - pH * 0.04, pY);
  ctx.closePath();
  ctx.fill();
  // Head
  ctx.beginPath();
  ctx.arc(pX, pY - pH * 0.79, pH * 0.088, 0, Math.PI * 2);
  ctx.fill();

  // Foreground crowd silhouette bobbing on the 144 BPM beat
  const crowdBaseY = y + h;
  const crowdTopY = stageY + h * 0.08;
  ctx.fillStyle = "#050608";
  ctx.beginPath();
  ctx.moveTo(x, crowdBaseY);
  const crowdCols = 24;
  for (let c = 0; c <= crowdCols; c++) {
    const cxPos = x + (c / crowdCols) * w;
    const phase = hash1(c * 4.7 + variant) * Math.PI * 2;
    const headBob = Math.sin(timing.beat0 * Math.PI + phase) * h * 0.008 + kick * h * 0.015;
    const bump = (hash1(c * 9.1) * 0.045 + 0.02) * h;
    ctx.lineTo(cxPos, crowdTopY + bump - headBob);
  }
  ctx.lineTo(x + w, crowdBaseY);
  ctx.closePath();
  ctx.fill();

  // Raised phone screens & hype hands in crowd
  for (let p = 0; p < 7; p++) {
    const px = x + w * (0.12 + hash1(p * 11.3 + variant) * 0.76);
    const py = crowdTopY - h * (0.01 + hash1(p * 3.1) * 0.03) - kick * h * 0.014;
    ctx.fillStyle = p % 2 === 0 ? "rgba(255,255,255,0.75)" : theme.beamA;
    ctx.fillRect(px, py, Math.max(2, w * 0.012), Math.max(4, h * 0.014));
  }

  // Subtle raw-mic VHS / clipping red tint when unmastered
  if (!mastered) {
    ctx.fillStyle = "rgba(255, 46, 84, 0.16)";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    for (let sl = 0; sl < 6; sl++) {
      const sy = y + ((hash1(sl + Math.floor(t * 30)) * 0.9) * h);
      ctx.fillRect(x, sy, w, 2);
    }
  }

  ctx.restore();
}

/**
 * Draws a jagged raw blown-out phone-mic waveform (for Act 1 & RAW states).
 */
function drawJaggedWaveform(ctx, x, y, w, amp, timing, {
  color = COLORS.crimson,
  secondaryColor = COLORS.bone,
  samples = 140,
  clipping = true,
  lineWidth = 4,
} = {}) {
  const t = timing.timeSec;
  const punch = 0.75 + 0.55 * timing.kick;

  // Clipping threshold rails
  if (clipping) {
    ctx.save();
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = "rgba(255, 46, 84, 0.45)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y - amp * 0.88);
    ctx.lineTo(x + w, y - amp * 0.88);
    ctx.moveTo(x, y + amp * 0.88);
    ctx.lineTo(x + w, y + amp * 0.88);
    ctx.stroke();
    ctx.restore();
  }

  // Secondary ghost jagged line
  for (let pass = 0; pass < 2; pass++) {
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const px = x + u * w;
      const env = Math.sin(u * Math.PI);
      const jitter =
        Math.sin(u * 68 + t * 42 + pass * 1.4) * 0.52 +
        Math.sin(u * 155 - t * 65 + pass) * 0.42 +
        (hash1(i * 13 + Math.floor(t * 24) * 7 + pass * 99) * 2 - 1) * 0.55;
      let val = jitter * env * punch * (pass === 0 ? 1.15 : 0.85);
      // Hard-clip distortion flat-tops!
      if (clipping) {
        val = Math.max(-0.90, Math.min(0.90, val));
      }
      const py = y + val * amp;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = pass === 0 ? color : secondaryColor;
    ctx.lineWidth = pass === 0 ? lineWidth : Math.max(1.5, lineWidth * 0.5);
    ctx.globalAlpha = pass === 0 ? 0.92 : 0.75;
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Draws the silky cyan/volt mastered studio spectrum + smooth harmonic spline.
 */
function drawStudioSpectrum(ctx, x, y, w, maxH, timing, {
  barCount = 64,
  mirror = true,
  reveal = 1,
} = {}) {
  const t = timing.timeSec;
  const kick = timing.kick;
  const snare = timing.snare;
  const hat = timing.hat;
  const gap = w / barCount;
  const barW = Math.max(2.5, gap * 0.54);

  ctx.save();
  for (let i = 0; i < barCount; i++) {
    const u = i / (barCount - 1);
    const distCenter = Math.abs(u - 0.5) * 2;
    const sweepReveal = clamp01((reveal * 1.3 - distCenter * 0.65) * 2.2);
    if (sweepReveal <= 0.01) continue;

    // Musical frequency band response: sub-bass center/left, mids harmonic, sparkling highs
    const sub = Math.exp(-Math.pow(distCenter * 2.6, 2)) * (0.45 + 0.55 * kick);
    const mid = Math.sin(u * 14 + t * 9.5) * 0.22 + Math.cos(u * 23 - t * 13) * 0.16;
    const high = Math.sin(u * 42 + t * 24) * 0.12 * (0.5 + hat * 0.8 + snare * 0.6);
    const arch = Math.pow(Math.sin(u * Math.PI), 0.68);
    const mag = clamp01((sub + Math.abs(mid) + Math.abs(high) + 0.12) * arch) * sweepReveal;

    const bh = Math.max(4, mag * maxH);
    const bx = x + i * gap + (gap - barW) * 0.5;

    // Silky cyan -> acid volt gradient across spectrum
    const grad = ctx.createLinearGradient(bx, y - bh, bx, y + (mirror ? bh : 0));
    grad.addColorStop(0, COLORS.volt);
    grad.addColorStop(0.45, COLORS.cyan);
    grad.addColorStop(0.55, COLORS.cyan);
    grad.addColorStop(1, COLORS.volt);

    ctx.fillStyle = grad;
    if (mirror) {
      roundRectPath(ctx, bx, y - bh, barW, bh * 2, barW * 0.5);
      ctx.fill();
    } else {
      roundRectPath(ctx, bx, y - bh, barW, bh, barW * 0.5);
      ctx.fill();
    }
  }

  // Smooth glowing master spline over center
  ctx.beginPath();
  const pts = 96;
  for (let i = 0; i <= pts; i++) {
    const u = i / pts;
    const px = x + u * w;
    const arch = Math.sin(u * Math.PI);
    const wave =
      (Math.sin(u * 12 + t * 14) * 0.55 + Math.sin(u * 26 - t * 20) * 0.28) *
      arch * maxH * 0.42 * (0.65 + 0.45 * kick) * reveal;
    if (i === 0) ctx.moveTo(px, y + wave);
    else ctx.lineTo(px, y + wave);
  }
  ctx.strokeStyle = COLORS.bone;
  ctx.lineWidth = 2.6;
  ctx.shadowColor = COLORS.cyan;
  ctx.shadowBlur = 16;
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws a sleek titanium dark-mode smartphone bezel with electric cyan/coral rim glints.
 */
function drawPhoneShell(ctx, x, y, w, h, {
  radius = 42,
  rimBoost = 1,
} = {}) {
  ctx.save();
  // Drop shadow
  ctx.shadowColor = "rgba(0,0,0,0.75)";
  ctx.shadowBlur = 55;
  ctx.shadowOffsetY = 22;
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.fillStyle = "#0C0E13";
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // Dual cyan / coral rim glint border
  const rimGrad = ctx.createLinearGradient(x, y, x + w, y + h);
  rimGrad.addColorStop(0, COLORS.cyan);
  rimGrad.addColorStop(0.32, "rgba(247,247,242,0.32)");
  rimGrad.addColorStop(0.68, "rgba(247,247,242,0.14)");
  rimGrad.addColorStop(1, COLORS.coral);

  roundRectPath(ctx, x, y, w, h, radius);
  ctx.lineWidth = 3.2 * rimBoost;
  ctx.strokeStyle = rimGrad;
  ctx.stroke();

  // Inner obsidian screen bezel
  const pad = Math.max(10, w * 0.032);
  roundRectPath(ctx, x + pad, y + pad, w - pad * 2, h - pad * 2, radius - pad * 0.72);
  ctx.fillStyle = "#050608";
  ctx.fill();

  // Dynamic Island pill at top
  const islandW = w * 0.27;
  const islandH = Math.max(14, h * 0.024);
  roundRectPath(ctx, x + (w - islandW) / 2, y + pad + 10, islandW, islandH, islandH / 2);
  ctx.fillStyle = "#000000";
  ctx.fill();
  ctx.restore();

  return {
    sx: x + pad,
    sy: y + pad,
    sw: w - pad * 2,
    sh: h - pad * 2,
    sr: radius - pad * 0.72,
  };
}

// ============================================================================
// ACT 1: KINETIC HOOK (Bars 1-2, Beats 1-8, 0.00s - 3.33s)
// ============================================================================
function renderAct1(ctx, w, h, timing) {
  const { beat0, cues, kick, beatFlash } = timing;
  const isPortrait = h > w;
  const minDim = Math.min(w, h);

  // Beats 1-2: "LIVE SHOW." (Obsidian dark + jagged red/white waveform + 4-frame opening bone flash)
  if (beat0 < cues.blownOutStart) {
    const localT = clamp01((beat0 - cues.liveShowStart) / Math.max(0.1, cues.blownOutStart - cues.liveShowStart));
    const isOpeningFlash = timing.frameIndex < 4;

    ctx.fillStyle = isOpeningFlash ? COLORS.bone : COLORS.obsidian;
    ctx.fillRect(0, 0, w, h);

    if (!isOpeningFlash) {
      drawGridBackground(ctx, w, h, 0.055, COLORS.bone, isPortrait ? 72 : 84);
      // Crimson raw-mic glow
      drawRadialGlow(ctx, w * 0.5, h * 0.52, minDim * 0.58, [
        [0, "rgba(255, 46, 84, 0.20)"],
        [0.6, "rgba(255, 77, 28, 0.06)"],
        [1, "rgba(0,0,0,0)"],
      ]);
      // Jagged blown-out waveform behind display type
      drawJaggedWaveform(ctx, w * 0.06, h * 0.53, w * 0.88, h * (isPortrait ? 0.14 : 0.21), timing, {
        color: COLORS.crimson,
        secondaryColor: "rgba(247,247,242,0.55)",
        lineWidth: isPortrait ? 4.5 : 5.5,
      });
    }

    const scalePunch = lerp(1.18, 1.0, easeOutExpo(localT * 3.5)) * (1 + kick * 0.032);
    ctx.save();
    ctx.translate(w / 2, h * 0.48);
    ctx.scale(scalePunch, scalePunch);
    const titleSize = isPortrait ? 132 : 196;
    drawDisplayText(ctx, "LIVE SHOW.", 0, 0, {
      size: titleSize,
      color: isOpeningFlash ? COLORS.obsidian : COLORS.bone,
      shadowColor: isOpeningFlash ? null : "rgba(255, 46, 84, 0.35)",
      shadowBlur: 28,
    });
    ctx.restore();

    if (!isOpeningFlash) {
      drawPill(ctx, w / 2, h * (isPortrait ? 0.66 : 0.73), "RAW PHONE MIC · CLIPPING +9.4 dB", {
        bg: "rgba(255, 46, 84, 0.18)",
        border: COLORS.crimson,
        textColor: COLORS.bone,
        dotColor: COLORS.crimson,
        fontSize: isPortrait ? 18 : 20,
      });
    }
    return;
  }

  // Beats 3-4: "BLOWN-OUT PHONE AUDIO." (High-contrast bone-white cut with red jagged waveform + camera shake)
  if (beat0 < cues.notAnymoreStart) {
    const localBeat = beat0 - cues.blownOutStart;
    const localT = clamp01(localBeat / Math.max(0.1, cues.notAnymoreStart - cues.blownOutStart));
    const showLine2 = localBeat >= (cues.notAnymoreStart - cues.blownOutStart) * 0.48;
    const isFlash = localBeat < 0.18;

    ctx.fillStyle = isFlash ? COLORS.crimson : COLORS.bone;
    ctx.fillRect(0, 0, w, h);

    const shakeX = (hash1(timing.frameIndex * 3.7) - 0.5) * 14 * kick;
    const shakeY = (hash1(timing.frameIndex * 9.1) - 0.5) * 14 * kick;

    ctx.save();
    ctx.translate(shakeX, shakeY);
    drawGridBackground(ctx, w, h, 0.075, COLORS.obsidian, 76);

    // Aggressive red jagged waveform slashing behind
    drawJaggedWaveform(ctx, w * 0.04, h * 0.52, w * 0.92, h * (isPortrait ? 0.17 : 0.24), timing, {
      color: isFlash ? COLORS.bone : COLORS.crimson,
      secondaryColor: COLORS.obsidian,
      lineWidth: 5,
    });

    const zoom = (1.02 + kick * 0.04) * lerp(1.12, 1.0, easeOutExpo(localT * 4));
    ctx.save();
    ctx.translate(w / 2, h * 0.48);
    ctx.scale(zoom, zoom);
    const sz = isPortrait ? 110 : 152;
    const textColor = isFlash ? COLORS.bone : COLORS.obsidian;
    drawDisplayText(ctx, "BLOWN-OUT", 0, showLine2 ? -sz * 0.56 : 0, {
      size: sz,
      color: textColor,
    });
    if (showLine2) {
      const l2Snap = easeOutBack(clamp01((localBeat - 0.95) * 3.5), 1.4);
      ctx.save();
      ctx.scale(lerp(0.86, 1.0, l2Snap), lerp(0.86, 1.0, l2Snap));
      drawDisplayText(ctx, "PHONE AUDIO.", 0, sz * 0.56, {
        size: sz,
        color: isFlash ? COLORS.volt : COLORS.crimson,
      });
      ctx.restore();
    }
    ctx.restore();

    drawPill(ctx, w / 2, h * (isPortrait ? 0.72 : 0.77), "DISTORTED · MONO · 1.2 kHz PEAK", {
      bg: COLORS.obsidian,
      border: COLORS.obsidian,
      textColor: COLORS.bone,
      dotColor: COLORS.crimson,
      fontSize: isPortrait ? 17 : 19,
    });
    ctx.restore();
    return;
  }

  // Beats 5-6: "NOT ANYMORE." (Full-screen #D9FF00 Acid Volt Flash + Bold Black Type)
  if (beat0 < cues.riserBladeStart) {
    const localBeat = beat0 - cues.notAnymoreStart;
    const localT = clamp01(localBeat / Math.max(0.1, cues.riserBladeStart - cues.notAnymoreStart));
    // Crisp 4-frame pure white impact lead-in, then full-screen #D9FF00 Acid Volt!
    const isHitFlash = localBeat < 0.16;
    ctx.fillStyle = isHitFlash ? COLORS.bone : COLORS.volt;
    ctx.fillRect(0, 0, w, h);

    // Bold geometric border frame
    const inset = isPortrait ? 34 : 44;
    ctx.strokeStyle = COLORS.obsidian;
    ctx.lineWidth = 3;
    ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);

    // Flattening waveform slams to silence line across Beat 6
    const flatten = smoothstep(0.35, 0.85, localT);
    const waveAmp = lerp(h * 0.12, 2, flatten);
    drawJaggedWaveform(ctx, w * 0.08, h * 0.50, w * 0.84, waveAmp, timing, {
      color: "rgba(7,7,10,0.28)",
      secondaryColor: COLORS.obsidian,
      clipping: false,
      lineWidth: 3.5,
    });

    const snap = elasticSnap(clamp01(localT * 2.6));
    const scale = lerp(1.38, 1.0, snap) * (1 + kick * 0.035);
    ctx.save();
    ctx.translate(w / 2, h * 0.49);
    ctx.scale(scale, scale);
    if (isPortrait) {
      drawDisplayText(ctx, "NOT", 0, -82, { size: 158, color: COLORS.obsidian });
      drawDisplayText(ctx, "ANYMORE.", 0, 76, { size: 138, color: COLORS.obsidian });
    } else {
      drawDisplayText(ctx, "NOT ANYMORE.", 0, 0, { size: 184, color: COLORS.obsidian });
    }
    ctx.restore();

    drawMonoText(ctx, "ENCORECUT // STUDIO MASTERING ENGINE", w / 2, h - inset - 28, {
      size: isPortrait ? 17 : 19,
      color: COLORS.obsidian,
      align: "center",
    });
    return;
  }

  // Beats 7-8: Fast Snap-Zoom Riser into a Glowing Horizontal Light Blade
  const riserT = clamp01((beat0 - cues.riserBladeStart) / Math.max(0.1, cues.dropStart - cues.riserBladeStart));
  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);

  // Accelerating radial speed-zoom lines converging into center blade
  ctx.save();
  ctx.translate(w / 2, h / 2);
  const zoomScale = lerp(0.85, 2.65, easeInExpo(riserT));
  for (let i = 0; i < 42; i++) {
    const angle = (i / 42) * Math.PI * 2;
    const dist = (0.14 + 0.55 * hash1(i * 17)) * minDim * (1.25 - riserT * 0.72);
    const len = (40 + 180 * riserT) * (0.5 + hash1(i * 5));
    ctx.strokeStyle = i % 3 === 0 ? COLORS.volt : i % 3 === 1 ? COLORS.cyan : COLORS.coral;
    ctx.globalAlpha = (0.15 + 0.55 * riserT) * (0.4 + 0.6 * hash1(i * 9));
    ctx.lineWidth = 1.5 + riserT * 2.5;
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle) * dist, Math.sin(angle) * dist);
    ctx.lineTo(Math.cos(angle) * (dist + len), Math.sin(angle) * (dist + len));
    ctx.stroke();
  }
  ctx.restore();

  // Snap-zooming concentric aperture rings
  ctx.save();
  ctx.translate(w / 2, h / 2);
  for (let r = 0; r < 3; r++) {
    const ringR = minDim * (0.18 + r * 0.14) * zoomScale * (1 - riserT * 0.35);
    ctx.strokeStyle = r === 0 ? COLORS.volt : r === 1 ? COLORS.cyan : "rgba(247,247,242,0.35)";
    ctx.lineWidth = 2 + r;
    ctx.globalAlpha = (1 - riserT * 0.4) * 0.55;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(10, ringR), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  // Glowing Horizontal Light Blade igniting across the center!
  const bladeW = w * lerp(0.18, 1.08, easeOutExpo(riserT));
  const bladeH = lerp(4, isPortrait ? 22 : 26, easeInExpo(riserT));
  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  // Cyan & Coral anamorphic flare wings
  const flareGrad = ctx.createLinearGradient(w / 2 - bladeW * 0.6, h / 2, w / 2 + bladeW * 0.6, h / 2);
  flareGrad.addColorStop(0, "rgba(0, 229, 255, 0)");
  flareGrad.addColorStop(0.22, COLORS.cyan);
  flareGrad.addColorStop(0.5, COLORS.volt);
  flareGrad.addColorStop(0.78, COLORS.coral);
  flareGrad.addColorStop(1, "rgba(255, 77, 28, 0)");

  ctx.fillStyle = flareGrad;
  ctx.globalAlpha = 0.35 + 0.65 * riserT;
  ctx.fillRect(w / 2 - bladeW * 0.6, h / 2 - bladeH * 2.8, bladeW * 1.2, bladeH * 5.6);

  // Hot core bloom
  drawRadialGlow(ctx, w / 2, h / 2, minDim * (0.22 + riserT * 0.45), [
    [0, "rgba(255, 255, 255, 0.95)"],
    [0.25, "rgba(217, 255, 0, 0.62)"],
    [0.58, "rgba(0, 229, 255, 0.20)"],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Razor-sharp white-hot blade center
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#FFFFFF";
  roundRectPath(ctx, w / 2 - bladeW / 2, h / 2 - bladeH * 0.45, bladeW, bladeH * 0.9, bladeH);
  ctx.fill();
  ctx.restore();

  // Telemetry tension countdown pill
  const syncPct = Math.min(99, Math.round(riserT * 100));
  drawPill(ctx, w / 2, h * (isPortrait ? 0.64 : 0.68), `LOCKING STUDIO MASTER · ${String(syncPct).padStart(2, "0")}%`, {
    bg: "rgba(7, 7, 10, 0.85)",
    border: COLORS.volt,
    textColor: COLORS.volt,
    dotColor: COLORS.cyan,
    fontSize: isPortrait ? 18 : 19,
  });

  // Final 2-frame pre-drop white-hot flash peak
  if (riserT > 0.94) {
    const peak = (riserT - 0.94) / 0.06;
    ctx.fillStyle = `rgba(217, 255, 0, ${peak * 0.85})`;
    ctx.fillRect(0, 0, w, h);
  }
}

// ============================================================================
// ACT 2: BEAT DROP & PRODUCT SHOWCASE (Bars 3-6, Beats 9-24, 3.33s - 10.00s)
// ============================================================================
function renderDropSpectrum(ctx, w, h, timing) {
  const { beat0, cues, kick } = timing;
  const isPortrait = h > w;
  const minDim = Math.min(w, h);
  const localBeat = beat0 - cues.dropStart;
  const localT = clamp01(localBeat / Math.max(0.1, cues.captureLabStart - cues.dropStart));

  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);
  drawGridBackground(ctx, w, h, 0.05, COLORS.cyan, 80);

  // Ambient cyan + volt drop bloom
  drawRadialGlow(ctx, w * 0.5, h * 0.5, minDim * (0.52 + kick * 0.12), [
    [0, "rgba(0, 229, 255, 0.22)"],
    [0.45, "rgba(217, 255, 0, 0.10)"],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Silky cyan/volt mastered studio spectrum snapping wide open!
  const specReveal = easeOutExpo(clamp01(localT * 3.2));
  const specW = w * (isPortrait ? 0.88 : 0.84);
  const specMaxH = h * (isPortrait ? 0.19 : 0.25);
  drawStudioSpectrum(ctx, (w - specW) / 2, h * 0.54, specW, specMaxH, timing, {
    barCount: isPortrait ? 48 : 72,
    mirror: true,
    reveal: specReveal,
  });

  // Live RAW MIC -> STUDIO MASTER pill flipping active right on Beat 9!
  const flipProgress = easeOutBack(clamp01((localBeat - 0.08) * 3.8), 1.6);
  const pillY = h * (isPortrait ? 0.30 : 0.26);
  const pillW = isPortrait ? 650 : 720;
  const pillH = isPortrait ? 78 : 82;
  const pillX = (w - pillW) / 2;

  ctx.save();
  roundRectPath(ctx, pillX, pillY - pillH / 2, pillW, pillH, pillH / 2);
  ctx.fillStyle = "rgba(17, 19, 24, 0.92)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(247, 247, 242, 0.18)";
  ctx.stroke();

  // Sliding active volt capsule moving from RAW MIC (left) -> STUDIO MASTER (right)
  const capPad = 7;
  const capW = pillW * 0.53;
  const capX = lerp(pillX + capPad, pillX + pillW - capW - capPad, clamp01(flipProgress));
  ctx.save();
  ctx.shadowColor = COLORS.volt;
  ctx.shadowBlur = 26 * clamp01(flipProgress);
  roundRectPath(ctx, capX, pillY - pillH / 2 + capPad, capW, pillH - capPad * 2, (pillH - capPad * 2) / 2);
  ctx.fillStyle = flipProgress > 0.35 ? COLORS.volt : COLORS.crimson;
  ctx.fill();
  ctx.restore();

  drawMonoText(ctx, "RAW MIC", pillX + pillW * 0.23, pillY + 1, {
    size: isPortrait ? 22 : 24,
    weight: 800,
    color: flipProgress > 0.35 ? "rgba(247,247,242,0.38)" : COLORS.bone,
    align: "center",
  });
  drawMonoText(ctx, "STUDIO MASTER", pillX + pillW * 0.72, pillY + 1, {
    size: isPortrait ? 22 : 24,
    weight: 800,
    color: flipProgress > 0.35 ? COLORS.obsidian : "rgba(247,247,242,0.45)",
    align: "center",
  });
  ctx.restore();

  // Telemetry line below spectrum
  drawPill(ctx, w / 2, h * (isPortrait ? 0.79 : 0.84), "48kHz STEREO · -14 LUFS · PHASE LOCKED", {
    bg: "rgba(0, 229, 255, 0.12)",
    border: COLORS.cyan,
    textColor: COLORS.cyan,
    dotColor: COLORS.volt,
    fontSize: isPortrait ? 18 : 19,
  });

  // Acid-volt shockwave ring + horizontal light wipe expanding on Beat 9!
  if (localT < 0.55) {
    const shockT = localT / 0.55;
    const ringR = lerp(20, Math.hypot(w, h) * 0.68, easeOutExpo(shockT));
    ctx.save();
    ctx.strokeStyle = COLORS.volt;
    ctx.lineWidth = lerp(28, 2, shockT);
    ctx.globalAlpha = (1 - shockT) * 0.92;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Secondary cyan ring
    ctx.strokeStyle = COLORS.cyan;
    ctx.lineWidth = lerp(12, 1, shockT);
    ctx.globalAlpha = (1 - shockT) * 0.65;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, ringR * 0.84, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Crisp 5-frame acid-volt drop impact flash
  if (localBeat < 0.20) {
    const fl = 1 - localBeat / 0.20;
    ctx.fillStyle = `rgba(217, 255, 0, ${fl * 0.78})`;
    ctx.fillRect(0, 0, w, h);
  }
}

function renderCaptureAudioLab(ctx, w, h, timing) {
  const { beat0, cues, kick } = timing;
  const isPortrait = h > w;
  const localBeat = beat0 - cues.captureLabStart;
  const dur = Math.max(0.1, cues.reelCinemaStart - cues.captureLabStart);
  const localT = clamp01(localBeat / dur);
  const enterT = easeOutExpo(clamp01(localBeat * 2.2));
  const exitWhip = smoothstep(0.88, 1.0, localT);

  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);
  drawGridBackground(ctx, w, h, 0.05, COLORS.bone, 76);

  // Subtle ambient rim glow behind phone
  drawRadialGlow(ctx, isPortrait ? w * 0.5 : w * 0.68, isPortrait ? h * 0.58 : h * 0.52, Math.min(w, h) * 0.45, [
    [0, "rgba(0, 229, 255, 0.20)"],
    [0.5, "rgba(217, 255, 0, 0.07)"],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Whip-pan camera translation
  const camX = lerp(w * 0.42, 0, enterT) - exitWhip * w * 0.28;
  ctx.save();
  ctx.translate(camX, 0);

  // Headline + badge placement
  if (isPortrait) {
    drawPill(ctx, w / 2, h * 0.105, "01 CAPTURE & 05 AUDIO LAB", {
      bg: "rgba(217, 255, 0, 0.12)",
      border: COLORS.volt,
      textColor: COLORS.volt,
      dotColor: COLORS.cyan,
      fontSize: 18,
    });
    const words = ["DROP.", "SYNC.", "MASTER."];
    const activeCount = localBeat < 0.7 ? 1 : localBeat < 1.5 ? 2 : 3;
    const startY = h * 0.175;
    for (let i = 0; i < words.length; i++) {
      const visible = i < activeCount;
      const color = i === 2 ? COLORS.volt : visible ? COLORS.bone : "rgba(247,247,242,0.16)";
      drawDisplayText(ctx, words[i], w / 2, startY + i * 94, {
        size: 98,
        color,
      });
    }
  } else {
    const leftX = w * 0.085;
    drawPill(ctx, leftX, h * 0.22, "01 CAPTURE & 05 AUDIO LAB", {
      bg: "rgba(217, 255, 0, 0.12)",
      border: COLORS.volt,
      textColor: COLORS.volt,
      dotColor: COLORS.cyan,
      align: "left",
      fontSize: 18,
    });
    const words = ["DROP.", "SYNC.", "MASTER."];
    const activeCount = localBeat < 0.7 ? 1 : localBeat < 1.5 ? 2 : 3;
    for (let i = 0; i < words.length; i++) {
      const visible = i < activeCount;
      const pop = i === activeCount - 1 ? 1 + kick * 0.025 : 1;
      ctx.save();
      ctx.translate(leftX, h * 0.36 + i * 134);
      ctx.scale(pop, pop);
      drawDisplayText(ctx, words[i], 0, 0, {
        size: 132,
        color: i === 2 ? COLORS.volt : visible ? COLORS.bone : "rgba(247,247,242,0.18)",
        align: "left",
      });
      ctx.restore();
    }
    drawMonoText(ctx, "AUTO-DETECT PEAK · DEEZER STUDIO STEM · ZERO DRIFT", leftX, h * 0.79, {
      size: 17,
      color: COLORS.muted,
      align: "left",
    });
  }

  // Tilted dark-mode phone frame
  const phoneW = isPortrait ? 520 : 410;
  const phoneH = isPortrait ? 910 : 760;
  const phoneCX = isPortrait ? w * 0.5 : w * 0.72;
  const phoneCY = isPortrait ? h * 0.655 : h * 0.51;
  const tilt = lerp(-0.18, -0.075, enterT) + Math.sin(localT * Math.PI) * 0.02;
  const phoneScale = (1 + kick * 0.02) * lerp(0.88, 1.0, enterT);

  ctx.save();
  ctx.translate(phoneCX, phoneCY);
  ctx.rotate(tilt);
  ctx.scale(phoneScale, phoneScale);

  const scr = drawPhoneShell(ctx, -phoneW / 2, -phoneH / 2, phoneW, phoneH, {
    radius: isPortrait ? 52 : 44,
  });

  // Inside Phone Screen: Clip drop + track match + 7-band studio EQ
  ctx.save();
  roundRectPath(ctx, scr.sx, scr.sy, scr.sw, scr.sh, scr.sr);
  ctx.clip();

  ctx.fillStyle = "#090B10";
  ctx.fillRect(scr.sx, scr.sy, scr.sw, scr.sh);

  // Header inside phone (cleanly below Dynamic Island pill)
  drawMonoText(ctx, "CAPTURE // AUDIO LAB", scr.sx + 24, scr.sy + 68, {
    size: 13,
    color: COLORS.cyan,
  });
  drawMonoText(ctx, "99.4% LOCK", scr.sx + scr.sw - 24, scr.sy + 68, {
    size: 13,
    color: COLORS.volt,
    align: "right",
  });

  // Dropped Concert Clip card animating into slot
  const dropProg = easeOutBack(clamp01(localBeat * 1.4), 1.3);
  const clipX = scr.sx + 22;
  const clipY = scr.sy + 96 - (1 - dropProg) * 140;
  const clipW = scr.sw - 44;
  const clipH = scr.sh * 0.39;

  ctx.save();
  roundRectPath(ctx, clipX, clipY, clipW, clipH, 20);
  ctx.clip();
  drawConcertStageVisual(ctx, clipX, clipY, clipW, clipH, timing, {
    variant: 0,
    mastered: localBeat >= 1.2,
  });
  ctx.restore();

  roundRectPath(ctx, clipX, clipY, clipW, clipH, 20);
  ctx.lineWidth = 2;
  ctx.strokeStyle = localBeat >= 1.2 ? COLORS.volt : COLORS.coral;
  ctx.stroke();

  // Floating badge on clip
  drawPill(ctx, clipX + clipW / 2, clipY + clipH - 26,
    localBeat >= 1.2 ? "STUDIO TRACK SYNCED · +0.012s" : "DROPPING CLIP · ANALYZING...", {
      bg: localBeat >= 1.2 ? COLORS.volt : "rgba(7,7,10,0.88)",
      border: localBeat >= 1.2 ? COLORS.volt : COLORS.coral,
      textColor: localBeat >= 1.2 ? COLORS.obsidian : COLORS.bone,
      fontSize: 13,
      padX: 14,
      padY: 7,
    });

  // Track Fingerprint & Sync Timeline Panel
  const eqBoxY = scr.sy + 104 + clipH;
  const eqBoxH = scr.sh - (eqBoxY - scr.sy) - 24;
  roundRectPath(ctx, clipX, eqBoxY, clipW, eqBoxH, 20);
  ctx.fillStyle = COLORS.gunmetal;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "rgba(0, 229, 255, 0.28)";
  ctx.stroke();

  drawMonoText(ctx, "STUDIO EQ · MASTER BUS", clipX + 20, eqBoxY + 28, {
    size: 13,
    color: COLORS.bone,
  });
  drawMonoText(ctx, "DEEZER STEM", clipX + clipW - 20, eqBoxY + 28, {
    size: 13,
    color: COLORS.cyan,
    align: "right",
  });

  // 12 crisp animated EQ bars inside phone
  const eqPadX = 24;
  const eqW = clipW - eqPadX * 2;
  const eqBaseY = eqBoxY + eqBoxH * 0.64;
  const eqMaxH = eqBoxH * 0.34;
  const bands = 12;
  const stepX = eqW / bands;
  const lockFactor = smoothstep(0.6, 1.8, localBeat);

  for (let b = 0; b < bands; b++) {
    const u = b / (bands - 1);
    const val = clamp01(
      0.32 +
      0.48 * Math.sin(u * 4.5 + timing.timeSec * 8 + b) * 0.5 +
      0.38 * kick * Math.exp(-Math.abs(u - 0.3) * 3) +
      0.24 * timing.hat * u
    );
    const bh = lerp(10, eqMaxH * val, 0.35 + 0.65 * lockFactor);
    const bx = clipX + eqPadX + b * stepX + stepX * 0.18;
    const bw = stepX * 0.64;
    const g = ctx.createLinearGradient(bx, eqBaseY - bh, bx, eqBaseY);
    g.addColorStop(0, COLORS.volt);
    g.addColorStop(1, COLORS.cyan);
    ctx.fillStyle = g;
    roundRectPath(ctx, bx, eqBaseY - bh, bw, bh, 4);
    ctx.fill();
  }

  // Master sync lock bar at bottom of phone
  const barY = eqBoxY + eqBoxH - 46;
  roundRectPath(ctx, clipX + 20, barY, clipW - 40, 22, 11);
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.fill();
  const fillProg = easeOutCubic(clamp01((localBeat - 0.3) / 2.2));
  roundRectPath(ctx, clipX + 20, barY, Math.max(24, (clipW - 40) * fillProg), 22, 11);
  ctx.fillStyle = fillProg > 0.85 ? COLORS.volt : COLORS.cyan;
  ctx.fill();

  ctx.restore(); // end phone clip
  ctx.restore(); // end phone transform
  ctx.restore(); // end whip pan

  // Whip-pan streaks on entry/exit
  drawMotionStreaks(ctx, w, h, clamp01(localBeat * 2.4), "left", COLORS.cyan);
  if (exitWhip > 0.01) {
    drawMotionStreaks(ctx, w, h, exitWhip, "left", COLORS.volt);
  }
}

function renderReelCinema(ctx, w, h, timing) {
  const { beat0, cues, kick } = timing;
  const isPortrait = h > w;
  const localBeat = beat0 - cues.reelCinemaStart;
  const dur = Math.max(0.1, cues.pulseFeedStart - cues.reelCinemaStart);
  const localT = clamp01(localBeat / dur);
  const zoomIn = easeOutExpo(clamp01(localBeat * 2.5));

  // A/B LISTEN flips live on exact beats!
  // Beat 15 (0..1): RAW MIC -> Beat 16 (1..2): STUDIO MASTER -> Beat 17 (2..3): RAW -> Beat 18 (3..4): STUDIO MASTER LOCK!
  const abStudio = Math.floor(localBeat) % 2 === 1 || localBeat >= 2.8;

  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);
  drawGridBackground(ctx, w, h, 0.045, abStudio ? COLORS.cyan : COLORS.crimson, 84);

  // Dynamic ambient rim behind player
  drawRadialGlow(ctx, isPortrait ? w * 0.5 : w * 0.34, h * 0.52, Math.min(w, h) * 0.46, [
    [0, abStudio ? "rgba(217, 255, 0, 0.18)" : "rgba(255, 46, 84, 0.22)"],
    [0.55, abStudio ? "rgba(0, 229, 255, 0.08)" : "rgba(255, 77, 28, 0.08)"],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Match-cut zoom into sleek 9:16 Stage Player
  const stageH = isPortrait ? 1020 : 840;
  const stageW = Math.round(stageH * (9 / 16));
  const stageCX = isPortrait ? w * 0.5 : w * 0.33;
  const stageCY = isPortrait ? h * 0.56 : h * 0.51;
  const sc = lerp(0.76, 1.0, zoomIn) * (1 + kick * 0.022);

  // Reactive flanking audio bars (on left & right of 9:16 stage)
  const sideBarCount = 18;
  const sideBarSpan = stageH * 0.72;
  const sideStartY = stageCY - sideBarSpan / 2;
  for (let side = -1; side <= 1; side += 2) {
    const anchorX = stageCX + side * (stageW * 0.5 * sc + (isPortrait ? 32 : 44));
    for (let i = 0; i < sideBarCount; i++) {
      const u = i / (sideBarCount - 1);
      const arch = Math.sin(u * Math.PI);
      const mag = (0.25 + 0.75 * Math.abs(Math.sin(u * 9 + timing.timeSec * 12 + side))) * arch * (0.65 + 0.55 * kick);
      const len = (isPortrait ? 64 : 88) * mag;
      const by = sideStartY + u * sideBarSpan;
      ctx.fillStyle = abStudio ? (i % 2 === 0 ? COLORS.volt : COLORS.cyan) : COLORS.crimson;
      ctx.globalAlpha = 0.85;
      const rx = side > 0 ? anchorX : anchorX - len;
      roundRectPath(ctx, rx, by - 4, Math.max(6, len), 8, 4);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // 9:16 Stage Player Card (object-contain framing on #000000!)
  ctx.save();
  ctx.translate(stageCX, stageCY);
  ctx.scale(sc, sc);

  const px = -stageW / 2;
  const py = -stageH / 2;
  ctx.shadowColor = "rgba(0,0,0,0.8)";
  ctx.shadowBlur = 48;
  roundRectPath(ctx, px, py, stageW, stageH, 34);
  ctx.fillStyle = "#000000";
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.save();
  roundRectPath(ctx, px, py, stageW, stageH, 34);
  ctx.clip();

  // Inner concert stage strictly on #000000 background
  drawConcertStageVisual(ctx, px, py, stageW, stageH, timing, {
    variant: 1,
    mastered: abStudio,
  });

  // Safe-zone kinetic HUD overlay inside 9:16 reel
  drawPill(ctx, 0, py + 52, abStudio ? "STUDIO MASTER · 9:16" : "RAW PHONE AUDIO", {
    bg: abStudio ? "rgba(7,7,10,0.82)" : "rgba(255,46,84,0.86)",
    border: abStudio ? COLORS.volt : COLORS.bone,
    textColor: abStudio ? COLORS.volt : COLORS.bone,
    dotColor: abStudio ? COLORS.volt : COLORS.bone,
    fontSize: 15,
    padX: 16,
    padY: 8,
  });

  // Safe-zone bottom kinetic title + A/B LISTEN live toggle inside player
  drawDisplayText(ctx, "MAIN STAGE", 0, py + stageH - 155, {
    size: 46,
    color: COLORS.bone,
    shadowColor: "rgba(0,0,0,0.8)",
    shadowBlur: 18,
  });

  // Interactive A/B LISTEN toggle pill flipping live on beat!
  const abW = stageW * 0.78;
  const abH = 54;
  const abY = py + stageH - 82;
  roundRectPath(ctx, -abW / 2, abY - abH / 2, abW, abH, abH / 2);
  ctx.fillStyle = "rgba(7,7,10,0.88)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = abStudio ? COLORS.volt : COLORS.crimson;
  ctx.stroke();

  const slideX = abStudio ? 4 : -abW * 0.46;
  roundRectPath(ctx, slideX, abY - abH / 2 + 5, abW * 0.46, abH - 10, (abH - 10) / 2);
  ctx.fillStyle = abStudio ? COLORS.volt : COLORS.crimson;
  ctx.fill();

  drawMonoText(ctx, "A · RAW", -abW * 0.24, abY + 1, {
    size: 15,
    weight: 800,
    color: abStudio ? "rgba(247,247,242,0.5)" : COLORS.bone,
    align: "center",
  });
  drawMonoText(ctx, "B · STUDIO", abW * 0.24, abY + 1, {
    size: 15,
    weight: 800,
    color: abStudio ? COLORS.obsidian : "rgba(247,247,242,0.5)",
    align: "center",
  });

  ctx.restore(); // end clip

  // Outer player bezel rim
  roundRectPath(ctx, px, py, stageW, stageH, 34);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = abStudio ? COLORS.volt : COLORS.crimson;
  ctx.stroke();
  ctx.restore();

  // Headline + Telemetry copy
  if (isPortrait) {
    drawPill(ctx, w / 2, h * 0.09, "02 REEL CINEMA · A/B LISTEN LIVE", {
      bg: "rgba(0, 229, 255, 0.12)",
      border: COLORS.cyan,
      textColor: COLORS.cyan,
      dotColor: COLORS.volt,
      fontSize: 18,
    });
    drawDisplayText(ctx, "STUDIO 9:16", w / 2, h * 0.165, { size: 108, color: COLORS.bone });
    drawDisplayText(ctx, "REELS.", w / 2, h * 0.23, { size: 108, color: COLORS.volt });

    drawMonoText(ctx, "OBJECT-CONTAIN FRAMING · ZERO CROP · INSTANT A/B", w / 2, h * 0.90, {
      size: 17,
      color: COLORS.muted,
      align: "center",
    });
  } else {
    const rightX = w * 0.56;
    drawPill(ctx, rightX, h * 0.25, "02 REEL CINEMA · LIVE A/B AUDITION", {
      bg: "rgba(0, 229, 255, 0.12)",
      border: COLORS.cyan,
      textColor: COLORS.cyan,
      dotColor: COLORS.volt,
      align: "left",
      fontSize: 18,
    });
    drawDisplayText(ctx, "STUDIO", rightX, h * 0.39, { size: 132, color: COLORS.bone, align: "left" });
    drawDisplayText(ctx, "9:16 REELS.", rightX, h * 0.52, { size: 132, color: COLORS.volt, align: "left" });

    drawPill(ctx, rightX, h * 0.67, abStudio ? "A/B LISTEN: B · STUDIO ACTIVE" : "A/B LISTEN: A · RAW MIC", {
      bg: abStudio ? "rgba(217, 255, 0, 0.16)" : "rgba(255, 46, 84, 0.20)",
      border: abStudio ? COLORS.volt : COLORS.crimson,
      textColor: abStudio ? COLORS.volt : COLORS.bone,
      dotColor: abStudio ? COLORS.volt : COLORS.crimson,
      align: "left",
      fontSize: 20,
      padX: 22,
      padY: 12,
    });
    drawMonoText(ctx, "SAFE-ZONE KINETIC OVERLAYS · H.264 60FPS EXPORT", rightX, h * 0.77, {
      size: 17,
      color: COLORS.muted,
      align: "left",
    });
  }

  // Crisp 4-frame bone flash on beat cut into Reel Cinema
  if (localBeat < 0.15) {
    const fl = 1 - localBeat / 0.15;
    ctx.fillStyle = `rgba(247, 247, 242, ${fl * 0.45})`;
    ctx.fillRect(0, 0, w, h);
  }
}

function renderPulseFeed(ctx, w, h, timing) {
  const { beat0, cues, kick } = timing;
  const isPortrait = h > w;
  const localBeat = beat0 - cues.pulseFeedStart;
  const dur = Math.max(0.1, cues.warRoomStart - cues.pulseFeedStart);
  const localT = clamp01(localBeat / dur);

  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);
  drawGridBackground(ctx, w, h, 0.05, COLORS.cyan, 80);

  // Snappy vertical swipe cards scrolling fan reels on every beat!
  const swipeIndex = Math.floor(localBeat) + easeOutBack(clamp01((localBeat % 1) * 2.8), 1.25);

  const cards = [
    { user: "@MAYA.LIVE", stage: "MAIN STAGE · FRONT ROW", score: "98.4 VIRAL", likes: "14.2K", variant: 2 },
    { user: "@ALEX_PIT", stage: "PIT RAIL · ENCORE DROP", score: "96.8 VIRAL", likes: "9.8K", variant: 0 },
    { user: "@SOLAR.CAM", stage: "BALCONY · LIGHT SHOW", score: "99.1 VIRAL", likes: "22.6K", variant: 1 },
    { user: "@VIBE.CREW", stage: "STAGE LEFT · BASS DROP", score: "97.5 VIRAL", likes: "18.1K", variant: 3 },
  ];

  // Draw 3 vertical swipe columns in landscape, or a dramatic stacked vertical swipe feed in portrait
  const cardW = isPortrait ? 520 : 320;
  const cardH = isPortrait ? 820 : 560;
  const gapY = cardH + 34;

  ctx.save();
  if (isPortrait) {
    // Center vertical swipe carousel
    const cx = w * 0.5;
    const cy = h * 0.61;
    // Clip feed region cleanly below headline
    ctx.beginPath();
    ctx.rect(0, h * 0.27, w, h * 0.70);
    ctx.clip();

    for (let i = -1; i <= 3; i++) {
      const card = cards[(i + 4) % cards.length];
      const offset = (i - swipeIndex) * gapY;
      const yPos = cy + offset;
      const dist = Math.abs(offset) / gapY;
      const sc = clamp01(1 - dist * 0.14) * (1 + (dist < 0.35 ? kick * 0.025 : 0));
      const alpha = clamp01(1 - dist * 0.55);
      drawFanFeedCard(ctx, cx, yPos, cardW * sc, cardH * sc, card, timing, alpha, dist < 0.35);
    }
  } else {
    // Three parallax vertical fan-feed columns on the right half
    const colCenters = [w * 0.54, w * 0.73, w * 0.91];
    for (let col = 0; col < 3; col++) {
      const isHeroCol = col === 1;
      const dir = col % 2 === 0 ? -1 : 1;
      const colSwipe = swipeIndex * (isHeroCol ? 1.0 : 0.75) * dir;
      for (let i = -2; i <= 3; i++) {
        const card = cards[(Math.abs(i + col * 2)) % cards.length];
        const yPos = h * 0.5 + (i - colSwipe) * (cardH + 28);
        if (yPos < -cardH || yPos > h + cardH) continue;
        const alpha = isHeroCol ? 1.0 : 0.42;
        const sc = isHeroCol ? 1.04 + kick * 0.025 : 0.90;
        drawFanFeedCard(ctx, colCenters[col], yPos, cardW * sc, cardH * sc, card, timing, alpha, isHeroCol);
      }
    }
    // Left gradient scrim so headline pops crystal clear
    const scrim = ctx.createLinearGradient(0, 0, w * 0.50, 0);
    scrim.addColorStop(0, COLORS.obsidian);
    scrim.addColorStop(0.76, "rgba(7,7,10,0.94)");
    scrim.addColorStop(1, "rgba(7,7,10,0)");
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, w * 0.52, h);
  }
  ctx.restore();

  // Headline
  if (isPortrait) {
    drawPill(ctx, w / 2, h * 0.09, "04 PULSE FEED · FAN DISCOVERY", {
      bg: "rgba(0, 229, 255, 0.14)",
      border: COLORS.cyan,
      textColor: COLORS.cyan,
      dotColor: COLORS.volt,
      fontSize: 18,
    });
    drawDisplayText(ctx, "POST TO", w / 2, h * 0.165, { size: 112, color: COLORS.bone });
    drawDisplayText(ctx, "FANS.", w / 2, h * 0.23, { size: 112, color: COLORS.volt });
  } else {
    const lx = w * 0.075;
    drawPill(ctx, lx, h * 0.28, "04 PULSE FEED · INSTANT SHARE", {
      bg: "rgba(0, 229, 255, 0.14)",
      border: COLORS.cyan,
      textColor: COLORS.cyan,
      dotColor: COLORS.volt,
      align: "left",
      fontSize: 18,
    });
    drawDisplayText(ctx, "POST TO", lx, h * 0.43, { size: 136, color: COLORS.bone, align: "left" });
    drawDisplayText(ctx, "FANS.", lx, h * 0.565, { size: 136, color: COLORS.volt, align: "left" });
    drawMonoText(ctx, "VERTICAL FAN REELS · STUDIO AUDIO LOCKED", lx, h * 0.69, {
      size: 18,
      color: COLORS.muted,
      align: "left",
    });
  }

  // Vertical swipe motion streaks on beat
  drawMotionStreaks(ctx, w, h, clamp01((localBeat % 1) * 3.5), "up", COLORS.cyan);
}

function drawFanFeedCard(ctx, cx, cy, w, h, card, timing, alpha, highlighted) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const x = cx - w / 2;
  const y = cy - h / 2;

  roundRectPath(ctx, x, y, w, h, 28);
  ctx.fillStyle = "#000000";
  ctx.fill();

  ctx.save();
  roundRectPath(ctx, x, y, w, h, 28);
  ctx.clip();

  drawConcertStageVisual(ctx, x, y, w, h, timing, { variant: card.variant, mastered: true });

  // Bottom dark gradient for card UI legibility
  const g = ctx.createLinearGradient(x, y + h * 0.58, x, y + h);
  g.addColorStop(0, "rgba(7,7,10,0)");
  g.addColorStop(1, "rgba(7,7,10,0.92)");
  ctx.fillStyle = g;
  ctx.fillRect(x, y + h * 0.58, w, h * 0.42);

  // Viral pill top-left
  drawPill(ctx, x + 18, y + 34, card.score, {
    bg: highlighted ? COLORS.volt : "rgba(7,7,10,0.82)",
    border: highlighted ? COLORS.volt : COLORS.cyan,
    textColor: highlighted ? COLORS.obsidian : COLORS.cyan,
    align: "left",
    fontSize: 13,
    padX: 12,
    padY: 6,
  });

  // Handle & telemetry
  drawMonoText(ctx, card.user, x + 22, y + h - 66, { size: 18, weight: 800, color: COLORS.bone });
  drawMonoText(ctx, card.stage, x + 22, y + h - 38, { size: 13, color: COLORS.muted });
  drawMonoText(ctx, `♥ ${card.likes}`, x + w - 22, y + h - 52, {
    size: 16,
    weight: 800,
    color: COLORS.volt,
    align: "right",
  });
  ctx.restore();

  roundRectPath(ctx, x, y, w, h, 28);
  ctx.lineWidth = highlighted ? 3.5 : 1.5;
  ctx.strokeStyle = highlighted ? COLORS.volt : "rgba(247,247,242,0.2)";
  ctx.stroke();
  ctx.restore();
}

function renderWarRoom(ctx, w, h, timing) {
  const { beat0, cues, kick } = timing;
  const isPortrait = h > w;
  const localBeat = beat0 - cues.warRoomStart;
  const dur = Math.max(0.1, cues.solarStart - cues.warRoomStart);
  const localT = clamp01(localBeat / dur);
  const enterT = easeOutExpo(clamp01(localBeat * 2.6));

  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);
  drawGridBackground(ctx, w, h, 0.055, COLORS.coral, 76);

  // Coral/volt war-room glow
  drawRadialGlow(ctx, w * 0.5, h * 0.54, Math.min(w, h) * 0.52, [
    [0, "rgba(255, 77, 28, 0.18)"],
    [0.55, "rgba(0, 229, 255, 0.06)"],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Whip-cut entrance slide
  const slideX = lerp(w * 0.34, 0, enterT);
  ctx.save();
  ctx.translate(slideX, 0);

  // Headline area
  if (isPortrait) {
    drawPill(ctx, w / 2, h * 0.09, "03 WAR ROOM · MULTI-ANGLE SUPERCUT", {
      bg: "rgba(255, 77, 28, 0.18)",
      border: COLORS.coral,
      textColor: COLORS.coral,
      dotColor: COLORS.volt,
      fontSize: 18,
    });
    drawDisplayText(ctx, "CUT LIVE", w / 2, h * 0.165, { size: 112, color: COLORS.bone });
    drawDisplayText(ctx, "RECAPS.", w / 2, h * 0.23, { size: 112, color: COLORS.volt });
  } else {
    drawPill(ctx, w * 0.06, h * 0.12, "03 WAR ROOM · REAL-TIME FESTIVAL CONSOLE", {
      bg: "rgba(255, 77, 28, 0.18)",
      border: COLORS.coral,
      textColor: COLORS.coral,
      dotColor: COLORS.volt,
      align: "left",
      fontSize: 18,
    });
    drawDisplayText(ctx, "CUT LIVE RECAPS.", w * 0.06, h * 0.215, {
      size: 108,
      color: COLORS.bone,
      align: "left",
    });
    drawPill(ctx, w * 0.94, h * 0.215, "SUPERCUT · 3 ANGLES LOCKED", {
      bg: COLORS.volt,
      border: COLORS.volt,
      textColor: COLORS.obsidian,
      align: "right",
      fontSize: 17,
    });
  }

  // Multi-angle Supercut Console Deck
  const deckX = isPortrait ? w * 0.055 : w * 0.06;
  const deckY = isPortrait ? h * 0.30 : h * 0.31;
  const deckW = isPortrait ? w * 0.89 : w * 0.88;
  const deckH = isPortrait ? h * 0.59 : h * 0.59;

  roundRectPath(ctx, deckX, deckY, deckW, deckH, 28);
  ctx.fillStyle = "rgba(17, 19, 24, 0.94)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 77, 28, 0.42)";
  ctx.stroke();

  // 3 multi-angle fan clip cards
  const angles = [
    { cam: "CAM 01 · FRONT ROW", tag: "APPROVED", variant: 0, accent: COLORS.volt },
    { cam: "CAM 02 · PIT LEFT", tag: "SYNCED 0ms", variant: 1, accent: COLORS.cyan },
    { cam: "CAM 03 · BALCONY", tag: "APPROVED", variant: 2, accent: COLORS.coral },
  ];
  const activeCam = Math.floor(localBeat * 1.4) % 3;

  const pad = isPortrait ? 22 : 28;
  const cardGap = isPortrait ? 16 : 24;
  const cardsAreaW = deckW - pad * 2;
  const cardW = (cardsAreaW - cardGap * 2) / 3;
  const cardH = isPortrait ? deckH * 0.46 : deckH * 0.56;

  for (let i = 0; i < 3; i++) {
    const a = angles[i];
    const cx = deckX + pad + i * (cardW + cardGap);
    const cy = deckY + pad;
    const isAct = i === activeCam;
    const pop = isAct ? 1 + kick * 0.025 : 1;

    ctx.save();
    ctx.translate(cx + cardW / 2, cy + cardH / 2);
    ctx.scale(pop, pop);
    const rx = -cardW / 2;
    const ry = -cardH / 2;

    roundRectPath(ctx, rx, ry, cardW, cardH, 18);
    ctx.save();
    ctx.clip();
    drawConcertStageVisual(ctx, rx, ry, cardW, cardH, timing, { variant: a.variant, mastered: true });
    ctx.restore();

    roundRectPath(ctx, rx, ry, cardW, cardH, 18);
    ctx.lineWidth = isAct ? 3.5 : 1.5;
    ctx.strokeStyle = isAct ? COLORS.volt : "rgba(247,247,242,0.2)";
    ctx.stroke();

    // Cam label & status
    drawPill(ctx, rx + 12, ry + 26, a.tag, {
      bg: isAct ? COLORS.volt : "rgba(7,7,10,0.85)",
      border: isAct ? COLORS.volt : a.accent,
      textColor: isAct ? COLORS.obsidian : a.accent,
      align: "left",
      fontSize: isPortrait ? 11 : 13,
      padX: 10,
      padY: 5,
    });
    drawMonoText(ctx, a.cam, rx + 14, ry + cardH - 22, {
      size: isPortrait ? 11 : 14,
      weight: 700,
      color: COLORS.bone,
    });
    ctx.restore();
  }

  // Multi-Clip Supercut Stitch Timeline below cards
  const tlY = deckY + pad + cardH + (isPortrait ? 32 : 28);
  const tlH = deckY + deckH - tlY - pad;
  roundRectPath(ctx, deckX + pad, tlY, cardsAreaW, tlH, 18);
  ctx.fillStyle = "#0A0C10";
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "rgba(247,247,242,0.14)";
  ctx.stroke();

  drawMonoText(ctx, "LIVE SUPERCUT STITCH · AUTO BEAT-CUT", deckX + pad + 20, tlY + 28, {
    size: isPortrait ? 13 : 15,
    color: COLORS.bone,
  });
  const stitchPct = Math.min(100, Math.round(easeOutCubic(localT) * 100));
  drawMonoText(ctx, `RENDER ${stitchPct}%`, deckX + pad + cardsAreaW - 20, tlY + 28, {
    size: isPortrait ? 14 : 16,
    weight: 800,
    color: COLORS.volt,
    align: "right",
  });

  // 3 stitched timeline tracks + moving playhead
  const trackX = deckX + pad + 20;
  const trackW = cardsAreaW - 40;
  const trackColors = [COLORS.volt, COLORS.cyan, COLORS.coral];
  const segs = [
    [0.0, 0.34],
    [0.34, 0.68],
    [0.68, 1.0],
  ];
  for (let tRow = 0; tRow < 3; tRow++) {
    const ty = tlY + 54 + tRow * (isPortrait ? 38 : 30);
    const th = isPortrait ? 24 : 19;
    roundRectPath(ctx, trackX, ty, trackW, th, 6);
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fill();

    const [s0, s1] = segs[tRow];
    const sx = trackX + s0 * trackW;
    const sw = (s1 - s0) * trackW - 4;
    roundRectPath(ctx, sx, ty, sw, th, 6);
    ctx.fillStyle = trackColors[tRow];
    ctx.globalAlpha = tRow === activeCam ? 0.95 : 0.45;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Playhead scrubbing across supercut timeline
  const playX = trackX + trackW * easeOutCubic(localT);
  ctx.strokeStyle = COLORS.bone;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(playX, tlY + 46);
  ctx.lineTo(playX, tlY + tlH - 16);
  ctx.stroke();

  ctx.restore();
  drawMotionStreaks(ctx, w, h, clamp01(localBeat * 2.5), "left", COLORS.coral);
}

// ============================================================================
// ACT 3: SOLAR SYSTEM BLAST-OUT (Bars 7-10, Beats 25-40, 10.00s - 16.67s)
// ============================================================================
function renderSolarSystem(ctx, w, h, timing) {
  const { beat0, cues, kick, timeSec } = timing;
  const isPortrait = h > w;
  const minDim = Math.min(w, h);
  const localBeat = beat0 - cues.solarStart;
  const dur = Math.max(0.1, cues.strobe1Start - cues.solarStart);
  const localT = clamp01(localBeat / dur);

  // Deep space obsidian backdrop
  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);

  // Blast-out pull-back zoom curve (Beat 25 blasts out from phone -> panoramic cosmos -> accelerates inward on Beats 37-40!)
  const blastOut = easeOutExpo(clamp01(localBeat / 2.2));
  const endDive = easeInExpo(smoothstep(0.78, 1.0, localT));
  const cameraZoom = lerp(2.25, 1.0, blastOut) + endDive * 0.55;

  const centerX = w * 0.5;
  const centerY = isPortrait ? h * 0.54 : h * 0.54;

  // Parallax deep starfield
  ctx.save();
  for (const s of STARFIELD) {
    const sx = ((s.x - 0.5) * (0.9 + cameraZoom * 0.22) + 0.5 + timeSec * 0.004 * s.z) % 1;
    const sy = ((s.y - 0.5) * (0.9 + cameraZoom * 0.22) + 0.5) % 1;
    const px = (sx < 0 ? sx + 1 : sx) * w;
    const py = (sy < 0 ? sy + 1 : sy) * h;
    const tw = 0.45 + 0.55 * Math.sin(timeSec * 4.5 + s.twinklePhase);
    ctx.fillStyle = s.tint;
    ctx.globalAlpha = tw * (0.35 + 0.55 * s.z);
    ctx.beginPath();
    ctx.arc(px, py, s.r * (0.85 + kick * 0.25), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Subtle cosmic golden & cyan nebula depth
  drawRadialGlow(ctx, centerX, centerY, minDim * 0.68, [
    [0, "rgba(255, 214, 138, 0.16)"],
    [0.35, "rgba(0, 229, 255, 0.06)"],
    [0.75, "rgba(255, 77, 28, 0.04)"],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Orbital plane dimensions (adapted cleanly for 16:9 wide vs 9:16 vertical so all 5 planets stay cleanly framed)
  const orbitRxBase = (isPortrait ? w * 0.45 : w * 0.54) * cameraZoom;
  const orbitRyBase = (isPortrait ? h * 0.27 : h * 0.34) * cameraZoom;
  const planeTilt = isPortrait ? -0.14 : -0.09 + Math.sin(localT * Math.PI) * 0.04;

  // Draw glowing orbital rings
  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.rotate(planeTilt);

  for (let i = 0; i < PLANET_SPEC.length; i++) {
    const p = PLANET_SPEC[i];
    const rx = orbitRxBase * p.radiusFactor;
    const ry = orbitRyBase * p.radiusFactor;

    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.strokeStyle = p.accent;
    ctx.globalAlpha = 0.18 + kick * 0.14;
    ctx.lineWidth = 1.6 + kick * 1.1;
    ctx.stroke();

    // Bright moving orbital signal arc behind each planet
    const angle = p.baseAngle + localT * Math.PI * 2 * p.speed * 1.65;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, angle - 0.65, angle);
    ctx.strokeStyle = i % 2 === 0 ? COLORS.volt : p.accent;
    ctx.globalAlpha = 0.55 + kick * 0.35;
    ctx.lineWidth = 2.8;
    ctx.stroke();
  }
  ctx.restore();

  // Compute projected positions of all 5 planets + star so we depth-sort back-to-front
  const cosTilt = Math.cos(planeTilt);
  const sinTilt = Math.sin(planeTilt);
  const drawables = [];

  // Central Star: ENCORECUT CORE
  drawables.push({ type: "star", depth: 0 });

  // Sequential highlight index during "5 WORLDS." (Beats 26-30)
  const highlightIdx =
    beat0 >= cues.callout5Worlds && beat0 < cues.calloutBrowser
      ? Math.floor((beat0 - cues.callout5Worlds) * 1.1) % 5
      : -1;

  for (let i = 0; i < PLANET_SPEC.length; i++) {
    const p = PLANET_SPEC[i];
    const rx = orbitRxBase * p.radiusFactor;
    const ry = orbitRyBase * p.radiusFactor;
    const angle = p.baseAngle + localT * Math.PI * 2 * p.speed * 1.65;

    const lx = Math.cos(angle) * rx;
    const ly = Math.sin(angle) * ry;
    const wx = centerX + lx * cosTilt - ly * sinTilt;
    const wy = centerY + lx * sinTilt + ly * cosTilt;
    const depth = Math.sin(angle); // -1 back, +1 front
    const depthScale = lerp(0.84, 1.18, (depth + 1) * 0.5);

    drawables.push({
      type: "planet",
      spec: p,
      index: i,
      x: wx,
      y: wy,
      depth,
      scale: depthScale,
      highlighted: highlightIdx === i,
    });
  }

  drawables.sort((a, b) => a.depth - b.depth);

  // Render sorted star + real sprite.webp planets
  for (const item of drawables) {
    if (item.type === "star") {
      const starR = (isPortrait ? 70 : 76) * cameraZoom * (1 + kick * 0.14);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      // Wide golden corona
      drawRadialGlow(ctx, centerX, centerY, starR * 3.8, [
        [0, "rgba(255, 243, 220, 0.96)"],
        [0.18, "rgba(255, 214, 138, 0.72)"],
        [0.45, "rgba(255, 159, 56, 0.25)"],
        [0.75, "rgba(255, 77, 28, 0.08)"],
        [1, "rgba(0,0,0,0)"],
      ]);
      // Horizontal anamorphic star flare
      const flareG = ctx.createLinearGradient(centerX - starR * 4.5, centerY, centerX + starR * 4.5, centerY);
      flareG.addColorStop(0, "rgba(255, 214, 138, 0)");
      flareG.addColorStop(0.5, "rgba(255, 243, 220, 0.75)");
      flareG.addColorStop(1, "rgba(255, 214, 138, 0)");
      ctx.fillStyle = flareG;
      ctx.fillRect(centerX - starR * 4.5, centerY - 2.5, starR * 9.0, 5);
      ctx.restore();

      // Solid incandescent star sphere
      const coreG = ctx.createRadialGradient(
        centerX - starR * 0.18, centerY - starR * 0.18, starR * 0.05,
        centerX, centerY, starR
      );
      coreG.addColorStop(0, "#FFFFFF");
      coreG.addColorStop(0.45, COLORS.goldCore);
      coreG.addColorStop(0.82, COLORS.goldMid);
      coreG.addColorStop(1, COLORS.goldWarm);
      ctx.fillStyle = coreG;
      ctx.beginPath();
      ctx.arc(centerX, centerY, starR * 0.78, 0, Math.PI * 2);
      ctx.fill();

      drawMonoText(ctx, "ENCORECUT CORE", centerX, centerY + starR * 1.18, {
        size: isPortrait ? 13 : 15,
        weight: 800,
        color: COLORS.goldCore,
        align: "center",
      });
    } else {
      const { spec, x, y, scale, highlighted } = item;
      const sprite = state.planets[spec.id];
      const basePx = (isPortrait ? 124 : 144) * spec.sizeScale * scale * cameraZoom;
      const pulsePx = basePx * (1 + kick * 0.095 + (highlighted ? 0.14 : 0));

      // Atmospheric halo pulsing with kick drum
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      drawRadialGlow(ctx, x, y, pulsePx * 0.78, [
        [0, spec.accent + "55"],
        [0.55, spec.accent + "1E"],
        [1, "rgba(0,0,0,0)"],
      ]);
      ctx.restore();

      // Draw authentic pre-baked sprite.webp!
      if (sprite && sprite.complete && sprite.naturalWidth > 0) {
        ctx.drawImage(sprite, x - pulsePx / 2, y - pulsePx / 2, pulsePx, pulsePx);
      } else {
        ctx.fillStyle = spec.accent;
        ctx.beginPath();
        ctx.arc(x, y, pulsePx * 0.35, 0, Math.PI * 2);
        ctx.fill();
      }

      // Orbiting mini-moon dot
      const moonAng = timeSec * 2.6 + item.index * 1.7;
      const moonR = pulsePx * (spec.hasRings ? 0.56 : 0.48);
      const mx = x + Math.cos(moonAng) * moonR;
      const my = y + Math.sin(moonAng) * moonR * 0.45;
      ctx.fillStyle = COLORS.volt;
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(3, 4.5 * scale), 0, Math.PI * 2);
      ctx.fill();

      // Crisp planet telemetry label pill (safely clamped within horizontal viewport bounds)
      const labelOffsetY = pulsePx * (spec.hasRings ? 0.44 : 0.56) + 16;
      const safeLabelX = Math.max(105, Math.min(w - 105, x));
      drawPill(ctx, safeLabelX, y + labelOffsetY, spec.label, {
        bg: highlighted ? COLORS.volt : "rgba(7, 7, 10, 0.86)",
        border: highlighted ? COLORS.volt : spec.accent,
        textColor: highlighted ? COLORS.obsidian : COLORS.bone,
        dotColor: highlighted ? COLORS.obsidian : spec.accent,
        fontSize: isPortrait ? 13 : 14,
        padX: 12,
        padY: 6,
      });
    }
  }

  // Punchy beat callout headlines (top editorial safe-zone so solar system stays unobstructed!)
  let calloutTitle = "";
  let calloutSub = "";
  let calloutBeatStart = cues.callout5Worlds;

  if (beat0 >= cues.calloutZeroApp) {
    calloutTitle = "ZERO APP INSTALL.";
    calloutSub = "SCAN STAGE QR · INSTANT STUDIO REEL IN SAFARI & CHROME";
    calloutBeatStart = cues.calloutZeroApp;
  } else if (beat0 >= cues.calloutBrowser) {
    calloutTitle = "BROWSER NATIVE.";
    calloutSub = "REAL-TIME 3D MULTIVERSE · 60FPS · SERVER-SIDE MASTERING";
    calloutBeatStart = cues.calloutBrowser;
  } else if (beat0 >= cues.callout5Worlds) {
    calloutTitle = "5 WORLDS.";
    calloutSub = "CAPTURE · REEL CINEMA · WAR ROOM · PULSE FEED · AUDIO LAB";
    calloutBeatStart = cues.callout5Worlds;
  }

  if (calloutTitle) {
    const cLocal = clamp01((beat0 - calloutBeatStart) * 3.2);
    const cScale = lerp(1.16, 1.0, easeOutExpo(cLocal)) * (1 + kick * 0.025);
    const titleY = isPortrait ? h * 0.13 : h * 0.135;

    ctx.save();
    ctx.translate(w / 2, titleY);
    ctx.scale(cScale, cScale);
    drawDisplayText(ctx, calloutTitle, 0, 0, {
      size: isPortrait ? (calloutTitle.length > 14 ? 86 : 106) : 122,
      color: beat0 >= cues.calloutZeroApp ? COLORS.volt : COLORS.bone,
      shadowColor: "rgba(0,0,0,0.85)",
      shadowBlur: 24,
    });
    ctx.restore();

    drawPill(ctx, w / 2, titleY + (isPortrait ? 78 : 82), calloutSub, {
      bg: "rgba(7,7,10,0.82)",
      border: beat0 >= cues.calloutZeroApp ? COLORS.volt : "rgba(247,247,242,0.22)",
      textColor: beat0 >= cues.calloutZeroApp ? COLORS.volt : COLORS.cyan,
      fontSize: isPortrait ? 14 : 16,
      padX: 18,
      padY: 8,
    });
  }

  // Beat 25 blast-out light flash (phone explodes into cosmos!)
  if (localBeat < 0.24) {
    const fl = 1 - localBeat / 0.24;
    ctx.fillStyle = `rgba(255, 243, 220, ${fl * 0.72})`;
    ctx.fillRect(0, 0, w, h);
  }
}

// ============================================================================
// ACT 4: STROBE FINALE & LOGO SLAM (Bars 11-12, Beats 41-48, 16.67s - 20.00s)
// ============================================================================
function renderAct4(ctx, w, h, timing) {
  const { beat0, cues, kick } = timing;
  const isPortrait = h > w;
  const minDim = Math.min(w, h);

  // Beat 41: Strobe Flash 1 — Mastered Waveform Slam
  if (beat0 < cues.strobe2Start) {
    const t = clamp01(beat0 - cues.strobe1Start);
    ctx.fillStyle = COLORS.obsidian;
    ctx.fillRect(0, 0, w, h);

    // Chromatic RGB split glow
    drawRadialGlow(ctx, w * 0.48, h * 0.5, minDim * 0.55, [
      [0, "rgba(0, 229, 255, 0.32)"],
      [1, "rgba(0,0,0,0)"],
    ]);
    drawRadialGlow(ctx, w * 0.52, h * 0.5, minDim * 0.55, [
      [0, "rgba(217, 255, 0, 0.26)"],
      [1, "rgba(0,0,0,0)"],
    ]);

    const sc = lerp(1.22, 1.04, easeOutExpo(t));
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(sc, sc);
    drawStudioSpectrum(ctx, -w * 0.46, 0, w * 0.92, h * 0.32, timing, {
      barCount: isPortrait ? 44 : 68,
      mirror: true,
      reveal: 1,
    });
    drawDisplayText(ctx, "STUDIO AUDIO.", 0, 0, {
      size: isPortrait ? 114 : 168,
      color: COLORS.bone,
      shadowColor: "rgba(0,0,0,0.9)",
      shadowBlur: 24,
    });
    ctx.restore();

    if (t < 0.18) {
      ctx.fillStyle = `rgba(0, 229, 255, ${(1 - t / 0.18) * 0.42})`;
      ctx.fillRect(0, 0, w, h);
    }
    return;
  }

  // Beat 42: Strobe Flash 2 — Macro Planet Close-Up (real sprite.webp!)
  if (beat0 < cues.strobe3Start) {
    const t = clamp01(beat0 - cues.strobe2Start);
    ctx.fillStyle = "#040508";
    ctx.fillRect(0, 0, w, h);

    const sc = lerp(1.18, 1.02, easeOutExpo(t));
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(sc, sc);

    // Massive golden + cyan rim glow
    drawRadialGlow(ctx, 0, 0, minDim * 0.62, [
      [0, "rgba(0, 229, 255, 0.34)"],
      [0.5, "rgba(240, 186, 130, 0.18)"],
      [1, "rgba(0,0,0,0)"],
    ]);

    const feedSprite = state.planets["feed"];
    const cinemaSprite = state.planets["cinema"];
    const captureSprite = state.planets["capture"];
    const bigSize = minDim * (isPortrait ? 0.92 : 0.88);

    if (cinemaSprite && cinemaSprite.complete) {
      ctx.drawImage(cinemaSprite, -bigSize * 0.82, -bigSize * 0.56, bigSize * 0.72, bigSize * 0.72);
    }
    if (captureSprite && captureSprite.complete) {
      ctx.drawImage(captureSprite, bigSize * 0.16, -bigSize * 0.10, bigSize * 0.56, bigSize * 0.56);
    }
    if (feedSprite && feedSprite.complete) {
      ctx.drawImage(feedSprite, -bigSize * 0.52, -bigSize * 0.50, bigSize * 1.04, bigSize * 1.04);
    }

    drawDisplayText(ctx, "5 WORLDS.", 0, isPortrait ? h * 0.33 : h * 0.35, {
      size: isPortrait ? 116 : 156,
      color: COLORS.volt,
      shadowColor: "rgba(0,0,0,0.92)",
      shadowBlur: 28,
    });
    ctx.restore();

    if (t < 0.18) {
      ctx.fillStyle = `rgba(247, 247, 242, ${(1 - t / 0.18) * 0.45})`;
      ctx.fillRect(0, 0, w, h);
    }
    return;
  }

  // Beat 43: Strobe Flash 3 — 9:16 Stage Player Hyper-Punch
  if (beat0 < cues.strobe4Start) {
    const t = clamp01(beat0 - cues.strobe3Start);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);

    const stageH = isPortrait ? h * 0.86 : h * 0.88;
    const stageW = Math.round(stageH * (9 / 16));
    const sc = lerp(1.16, 1.0, easeOutExpo(t));

    // Blazing side beams in landscape
    drawRadialGlow(ctx, w / 2, h / 2, minDim * 0.65, [
      [0, "rgba(255, 77, 28, 0.36)"],
      [0.6, "rgba(0, 229, 255, 0.16)"],
      [1, "rgba(0,0,0,0)"],
    ]);

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(sc, sc);
    roundRectPath(ctx, -stageW / 2, -stageH / 2, stageW, stageH, 32);
    ctx.save();
    ctx.clip();
    drawConcertStageVisual(ctx, -stageW / 2, -stageH / 2, stageW, stageH, timing, {
      variant: 3,
      mastered: true,
      intensity: 1.35,
    });
    ctx.restore();

    roundRectPath(ctx, -stageW / 2, -stageH / 2, stageW, stageH, 32);
    ctx.lineWidth = 5;
    ctx.strokeStyle = COLORS.volt;
    ctx.stroke();

    drawDisplayText(ctx, "9:16 LIVE.", 0, 0, {
      size: isPortrait ? 124 : 152,
      color: COLORS.bone,
      shadowColor: "rgba(0,0,0,0.92)",
      shadowBlur: 28,
    });
    drawPill(ctx, 0, stageH * 0.36, "STUDIO MASTER · 60FPS", {
      bg: COLORS.volt,
      border: COLORS.volt,
      textColor: COLORS.obsidian,
      fontSize: 18,
    });
    ctx.restore();

    if (t < 0.16) {
      ctx.fillStyle = `rgba(255, 77, 28, ${(1 - t / 0.16) * 0.38})`;
      ctx.fillRect(0, 0, w, h);
    }
    return;
  }

  // Beat 44: Strobe Flash 4 — Full-Screen #D9FF00 Acid Volt Flash!
  if (beat0 < cues.logoSlamStart) {
    const t = clamp01(beat0 - cues.strobe4Start);
    ctx.fillStyle = COLORS.volt;
    ctx.fillRect(0, 0, w, h);

    // High-energy black radial impact lines
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.strokeStyle = "rgba(7,7,10,0.22)";
    ctx.lineWidth = 3;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2 + t * 0.35;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * minDim * 0.22, Math.sin(a) * minDim * 0.22);
      ctx.lineTo(Math.cos(a) * minDim * 0.9, Math.sin(a) * minDim * 0.9);
      ctx.stroke();
    }
    const sc = lerp(0.92, 1.18, easeInExpo(t));
    ctx.scale(sc, sc);
    drawDisplayText(ctx, "ENCORECUT.", 0, 0, {
      size: isPortrait ? 132 : 210,
      color: COLORS.obsidian,
    });
    ctx.restore();
    return;
  }

  // Beats 45-48 (18.33s -> 20.00s): IMPACT SLAM & CLEAN FADE OUT ON FRAME 1200!
  const slamDur = Math.max(0.1, cues.endBeat - cues.logoSlamStart);
  const slamBeat = beat0 - cues.logoSlamStart;
  const slamT = clamp01(slamBeat / slamDur);

  // Hard cut to obsidian #07070A
  ctx.fillStyle = COLORS.obsidian;
  ctx.fillRect(0, 0, w, h);

  // Tight golden radial pulse behind bold centered ENCORECUT
  const pulseExpand = easeOutExpo(clamp01(slamT * 2.1));
  const goldenR = minDim * lerp(0.16, 0.56, pulseExpand) * (1 + Math.exp(-slamT * 5) * 0.28);
  const goldenAlpha = lerp(0.92, 0.42, slamT);

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  drawRadialGlow(ctx, w / 2, h / 2, goldenR, [
    [0, `rgba(255, 243, 220, ${0.42 * goldenAlpha})`],
    [0.24, `rgba(255, 214, 138, ${0.34 * goldenAlpha})`],
    [0.54, `rgba(255, 159, 56, ${0.14 * goldenAlpha})`],
    [1, "rgba(0,0,0,0)"],
  ]);

  // Crisp expanding golden shock ring from Beat 45 slam
  if (slamT < 0.72) {
    const rt = slamT / 0.72;
    const ringR = lerp(minDim * 0.08, minDim * 0.62, easeOutExpo(rt));
    ctx.strokeStyle = COLORS.goldMid;
    ctx.lineWidth = lerp(8, 1, rt);
    ctx.globalAlpha = (1 - rt) * 0.65;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, ringR, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Subtle floating golden embers
  for (let e = 0; e < 36; e++) {
    const ang = hash1(e * 7.3) * Math.PI * 2;
    const dist = (0.14 + hash1(e * 13.7) * 0.42) * minDim * (0.65 + slamT * 0.55);
    const ex = w / 2 + Math.cos(ang) * dist;
    const ey = h / 2 + Math.sin(ang) * dist * 0.72 - slamT * 24;
    ctx.fillStyle = e % 4 === 0 ? COLORS.volt : COLORS.goldMid;
    ctx.globalAlpha = (0.25 + 0.55 * hash1(e * 3.1)) * (1 - slamT * 0.55);
    ctx.beginPath();
    ctx.arc(ex, ey, 1.5 + hash1(e * 5.9) * 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Impact Slam typography lockup: ENCORECUT + "Concert clips. Studio mastered."
  const slamScale = lerp(1.24, 1.0, easeOutExpo(clamp01(slamT * 4.5)));
  ctx.save();
  ctx.translate(w / 2, h * 0.485);
  ctx.scale(slamScale, slamScale);

  // Subtle acoustic emblem bar above logo
  const barHeights = [10, 22, 34, 24, 14];
  const barGap = 11;
  const totalEmblemW = (barHeights.length - 1) * barGap;
  for (let b = 0; b < barHeights.length; b++) {
    const bh = barHeights[b] * (0.85 + 0.25 * Math.exp(-slamT * 4));
    ctx.fillStyle = b === 2 ? COLORS.volt : COLORS.goldMid;
    roundRectPath(ctx, -totalEmblemW / 2 + b * barGap - 2.5, (isPortrait ? -115 : -132) - bh / 2, 5, bh, 2.5);
    ctx.fill();
  }

  drawDisplayText(ctx, "ENCORECUT", 0, 0, {
    size: isPortrait ? 132 : 186,
    color: COLORS.bone,
    tracking: "-0.045em",
    shadowColor: "rgba(255, 214, 138, 0.35)",
    shadowBlur: 32,
  });

  // Clean subtitle fading in swiftly right after slam
  const subAlpha = smoothstep(0.08, 0.28, slamT);
  const subOffsetY = lerp(18, 0, easeOutCubic(subAlpha));
  ctx.globalAlpha = subAlpha;
  ctx.font = `500 ${isPortrait ? 34 : 38}px "Space Grotesk", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if ("letterSpacing" in ctx) ctx.letterSpacing = "0.02em";
  ctx.fillStyle = COLORS.goldCore;
  ctx.fillText("Concert clips. Studio mastered.", 0, (isPortrait ? 96 : 118) + subOffsetY);
  ctx.restore();

  // 3-frame golden flash right on Beat 45 slam
  if (slamBeat < 0.14) {
    const fl = 1 - slamBeat / 0.14;
    ctx.fillStyle = `rgba(255, 243, 220, ${fl * 0.55})`;
    ctx.fillRect(0, 0, w, h);
  }

  // Clean fade to obsidian/black across the final 16 frames ending completely clean on frame 1200!
  const remainingFrames = timing.totalFrames - 1 - timing.frameIndex;
  if (remainingFrames < 18) {
    const fadeOut = 1 - clamp01(remainingFrames / 18);
    ctx.fillStyle = `rgba(0, 0, 0, ${fadeOut * fadeOut})`;
    ctx.fillRect(0, 0, w, h);
  }
}

// ============================================================================
// TECHNICAL TELEMETRY CHROME (Apple Pro-Level Corner Micro-HUD)
// ============================================================================
function renderTelemetryChrome(ctx, w, h, timing) {
  const { beat0, cues, timeSec, barNumber, bpm } = timing;
  // Hide chrome during pure full-screen volt flashes, strobe beat 44, and final logo slam
  const hideChrome =
    (beat0 >= cues.notAnymoreStart && beat0 < cues.riserBladeStart) ||
    (beat0 >= cues.strobe4Start);
  if (hideChrome) return;

  const isLightBg = beat0 >= cues.blownOutStart && beat0 < cues.notAnymoreStart;
  const fg = isLightBg ? "rgba(7, 7, 10, 0.65)" : "rgba(247, 247, 242, 0.50)";
  const accent = isLightBg ? COLORS.crimson : COLORS.volt;
  const padX = h > w ? 40 : 48;
  const padY = h > w ? 38 : 34;

  // Top-left brand mark
  ctx.save();
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(padX + 5, padY, 4.5, 0, Math.PI * 2);
  ctx.fill();
  drawMonoText(ctx, "ENCORECUT", padX + 18, padY + 0.5, {
    size: 14,
    weight: 800,
    color: fg,
  });

  // Top-right beat & timecode telemetry
  const tc = `00:${timeSec.toFixed(2).padStart(5, "0")}`;
  const barStr = `BAR ${String(Math.min(12, barNumber)).padStart(2, "0")}/12`;
  drawMonoText(ctx, `${Math.round(bpm)} BPM · ${barStr} · ${tc}`, w - padX, padY + 0.5, {
    size: 14,
    weight: 700,
    color: fg,
    align: "right",
  });

  // Bottom ultra-thin 2px progress playhead
  const progW = w - padX * 2;
  const progY = h - (h > w ? 28 : 22);
  ctx.fillStyle = isLightBg ? "rgba(7,7,10,0.14)" : "rgba(247,247,242,0.10)";
  ctx.fillRect(padX, progY, progW, 2.5);
  ctx.fillStyle = accent;
  ctx.fillRect(padX, progY, progW * timing.progress, 2.5);
  ctx.restore();
}

// ============================================================================
// MASTER FRAME DISPATCHER: window.__renderFrame(frameIndex, totalFrames)
// ============================================================================
function renderFrame(frameIndex, totalFrames) {
  const { ctx, width: w, height: h, bpm, fps } = state;
  const timing = evaluateTiming(frameIndex, totalFrames, bpm, fps);
  const { beat0, cues } = timing;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if (beat0 < cues.dropStart) {
    renderAct1(ctx, w, h, timing);
  } else if (beat0 < cues.captureLabStart) {
    renderDropSpectrum(ctx, w, h, timing);
  } else if (beat0 < cues.reelCinemaStart) {
    renderCaptureAudioLab(ctx, w, h, timing);
  } else if (beat0 < cues.pulseFeedStart) {
    renderReelCinema(ctx, w, h, timing);
  } else if (beat0 < cues.warRoomStart) {
    renderPulseFeed(ctx, w, h, timing);
  } else if (beat0 < cues.solarStart) {
    renderWarRoom(ctx, w, h, timing);
  } else if (beat0 < cues.strobe1Start) {
    renderSolarSystem(ctx, w, h, timing);
  } else {
    renderAct4(ctx, w, h, timing);
  }

  // Subtle dark cinematic vignette on obsidian scenes
  const isVoltOrWhite =
    (beat0 >= cues.blownOutStart && beat0 < cues.riserBladeStart) ||
    (beat0 >= cues.strobe4Start && beat0 < cues.logoSlamStart);
  if (!isVoltOrWhite) {
    drawVignette(ctx, w, h, 0.42);
  }

  renderTelemetryChrome(ctx, w, h, timing);
  ctx.restore();

  return {
    frameIndex,
    beatNumber: timing.beatNumber,
    timeSec: Number(timing.timeSec.toFixed(4)),
  };
}

// ============================================================================
// ASSET PRELOADER & BOOTSTRAP
// ============================================================================
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(new Error(`Failed to load image: ${url} (${err?.message || "error"})`));
    img.src = url;
  });
}

async function initStudio({ width = 1920, height = 1080, bpm = DEFAULT_BPM, fps = DEFAULT_FPS } = {}) {
  state.width = width;
  state.height = height;
  state.bpm = bpm;
  state.fps = fps;

  const canvas = document.getElementById("stage");
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  state.canvas = canvas;
  state.ctx = canvas.getContext("2d", { alpha: false });
  state.ctx.imageSmoothingEnabled = true;
  state.ctx.imageSmoothingQuality = "high";

  // Ensure bundled Space Grotesk + JetBrains Mono fonts are loaded before frame 0
  await Promise.all([
    document.fonts.load('500 32px "Space Grotesk"'),
    document.fonts.load('700 64px "Space Grotesk"'),
    document.fonts.load('800 120px "Space Grotesk"'),
    document.fonts.load('500 18px "JetBrains Mono"'),
    document.fonts.load('700 20px "JetBrains Mono"'),
    document.fonts.load('800 24px "JetBrains Mono"'),
  ]);
  await document.fonts.ready;

  // Read-only load of manifest.json and all 5 real encore-core sprite.webp planets
  try {
    const res = await fetch("/assets/universes/manifest.json");
    if (res.ok) state.manifest = await res.json();
  } catch {
    // Manifest optional if sprites load directly
  }

  await Promise.all(
    PLANET_SPEC.map(async (p) => {
      const url = `/assets/universes/encore-core/${p.id}/sprite.webp`;
      state.planets[p.id] = await loadImage(url);
    })
  );

  state.ready = true;
  return {
    ready: true,
    width,
    height,
    bpm,
    fps,
    planetsLoaded: Object.keys(state.planets),
    fontsLoaded: document.fonts.size,
  };
}

// Expose deterministic global hooks for headless Chromium renderer
window.__initStudio = initStudio;
window.__renderFrame = renderFrame;
window.__studioState = state;
