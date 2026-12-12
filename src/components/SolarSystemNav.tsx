"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { mountSolarPlugins } from "@/modules/lego/solar-host"; // @lego
import { ensureAudioRig } from "@/lib/audio-rig";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import {
  SOLAR_PLANETS,
  type MoonId,
  type PlanetId,
  type PlanetShaderStyle,
} from "@/lib/solar-system-config";

export interface SolarSystemNavProps {
  activePlanet: PlanetId | null;
  activeMoon: MoonId | null;
  onSelectPlanet: (planet: PlanetId | null) => void;
  onSelectMoon: (planet: PlanetId, moon: MoonId) => void;
  onStepBack?: () => void;
  audioElement?: HTMLMediaElement | null;
  audioActive?: boolean;
  /** Mutable ref holding live Audio Lab energy (0..1) so 60fps updates never re-render React */
  externalAudioEnergyRef?: React.MutableRefObject<number>;
  planetBadges?: Partial<Record<PlanetId, string>>;
  moonBadges?: Partial<Record<MoonId, string>>;
  /** Pause 3D WebGL draws while full-screen 2D overlays (like PULSE FEED) are open */
  paused?: boolean;
}

// ============================================================================
// PROCEDURAL EQUIRECTANGULAR HDR ENVIRONMENT MAP (FOR PMREM REFLECTIONS)
// ============================================================================

function createProceduralSpaceEnvMap(
  renderer: THREE.WebGLRenderer
): THREE.WebGLRenderTarget {
  const w = 256;
  const h = 128;
  const data = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const phi = (v - 0.5) * Math.PI;
    const eqBand = Math.exp(-Math.pow(phi * 3.1, 2));
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const theta = u * Math.PI * 2;
      // Soft studio-space reflection lobes (warm solar arc + cool cyan horizon)
      const solarLobe = Math.pow(
        Math.max(0, Math.cos(theta - 0.6) * Math.cos(phi)),
        6
      );
      const cyanLobe = Math.pow(
        Math.max(0, Math.cos(theta - 3.6) * Math.cos(phi + 0.2)),
        4
      );
      const r = Math.min(
        255,
        Math.round(8 + eqBand * 16 + solarLobe * 195 + cyanLobe * 20)
      );
      const g = Math.min(
        255,
        Math.round(10 + eqBand * 22 + solarLobe * 205 + cyanLobe * 115)
      );
      const b = Math.min(
        255,
        Math.round(18 + eqBand * 36 + solarLobe * 95 + cyanLobe * 165)
      );
      const idx = (y * w + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  const equirect = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.SRGBColorSpace;
  equirect.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envRT = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();
  return envRT;
}

// Pre-baked deep-space volumetric nebula texture (eliminates millions of per-pixel background noise evaluations per frame!)
function createNebulaSkyTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // Deep obsidian base
    ctx.fillStyle = "#05060B";
    ctx.fillRect(0, 0, w, h);

    // Subtle galactic slate plane gradient
    const plane = ctx.createLinearGradient(0, h * 0.15, 0, h * 0.85);
    plane.addColorStop(0, "rgba(7, 9, 16, 0)");
    plane.addColorStop(0.5, "rgba(16, 22, 36, 0.55)");
    plane.addColorStop(1, "rgba(7, 9, 16, 0)");
    ctx.fillStyle = plane;
    ctx.fillRect(0, 0, w, h);

    // Layered soft volumetric nebula dust clouds (obsidian slate + faint cyan & volt light scatter)
    const clouds: Array<[number, number, number, string]> = [
      [0.18, 0.42, 0.24, "rgba(0, 229, 255, 0.09)"],
      [0.34, 0.55, 0.22, "rgba(18, 28, 48, 0.42)"],
      [0.52, 0.38, 0.28, "rgba(0, 229, 255, 0.075)"],
      [0.68, 0.6, 0.26, "rgba(217, 255, 0, 0.045)"],
      [0.84, 0.44, 0.24, "rgba(0, 229, 255, 0.08)"],
      [0.12, 0.65, 0.2, "rgba(255, 77, 28, 0.035)"],
      [0.62, 0.32, 0.19, "rgba(20, 30, 52, 0.38)"],
      [0.92, 0.52, 0.22, "rgba(217, 255, 0, 0.04)"],
    ];
    for (const [cx, cy, rad, col] of clouds) {
      const gx = cx * w;
      const gy = cy * h;
      const gr = rad * w;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
      g.addColorStop(0, col);
      g.addColorStop(0.55, col.replace(/[\d.]+\)$/, "0.025)"));
      g.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

// Soft radial volumetric glow sprite texture (for Central Sonic Star corona)
function createRadialGlowTexture(
  innerColor: string,
  midColor: string,
  outerColor: string
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const c = size / 2;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, innerColor);
    g.addColorStop(0.24, midColor);
    g.addColorStop(0.58, outerColor);
    g.addColorStop(1.0, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ============================================================================
// CINEMA-GRADE GLSL PROCEDURAL SHADER SUITE
// ============================================================================

const SIMPLEX_FBM_GLSL = /* glsl */ `
// LOW_Q (set via ShaderMaterial.defines on phones / weak GPUs) drops the finest
// noise octave everywhere: it is sub-pixel at mobile render scales anyway.
// The *_GAIN factors rescale the shorter sums back to the full amplitude range so
// threshold-driven features (magma rifts, ember veins, storms) still light up.
#ifdef LOW_Q
#define FBM_OCTAVES 3
#define FBM3_OCTAVES 2
#define RIDGED_OCTAVES 2
#define FBM_GAIN 1.0645
#define FBM3_GAIN 1.1557
#define RIDGED_GAIN 1.1449
#else
#define FBM_OCTAVES 4
#define FBM3_OCTAVES 3
#define RIDGED_OCTAVES 3
#define FBM_GAIN 1.0
#define FBM3_GAIN 1.0
#define RIDGED_GAIN 1.0
#endif
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
             i.z + vec4(0.0, i1.z, i2.z, 1.0))
           + i.y + vec4(0.0, i1.y, i2.y, 1.0))
           + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}

float fbm(vec3 p) {
  float value = 0.0;
  float amp = 0.54;
  float freq = 1.0;
  for (int i = 0; i < FBM_OCTAVES; i++) {
    value += amp * snoise(p * freq);
    freq *= 2.04;
    amp *= 0.48;
  }
  return value * FBM_GAIN;
}

float ridgedFbm(vec3 p) {
  float value = 0.0;
  float amp = 0.56;
  float freq = 1.0;
  for (int i = 0; i < RIDGED_OCTAVES; i++) {
    float n = 1.0 - abs(snoise(p * freq));
    value += amp * n * n;
    freq *= 2.1;
    amp *= 0.46;
  }
  return value * RIDGED_GAIN;
}

float fbm3(vec3 p) {
  float value = 0.0;
  float amp = 0.55;
  float freq = 1.0;
  for (int i = 0; i < FBM3_OCTAVES; i++) {
    value += amp * snoise(p * freq);
    freq *= 2.02;
    amp *= 0.48;
  }
  return value * FBM3_GAIN;
}

float ridged2(vec3 p) {
  float n1 = 1.0 - abs(snoise(p));
  float n2 = 1.0 - abs(snoise(p * 2.05));
  return 0.62 * n1 * n1 + 0.38 * n2 * n2;
}
`;

// --- DEEP SPACE VOLUMETRIC NEBULA SKY DOME ---
const NEBULA_VERTEX_SHADER = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const NEBULA_FRAGMENT_SHADER = /* glsl */ `
${SIMPLEX_FBM_GLSL}
uniform float uTime;
varying vec3 vDir;

void main() {
  vec3 d = normalize(vDir);
  float galacticPlane = exp(-pow(d.y * 2.6 + snoise(d * 1.4) * 0.35, 2.0));
  float n1 = fbm(d * 2.1 + vec3(uTime * 0.004, 0.0, -uTime * 0.003));
  float n2 = fbm(d * 4.2 + vec3(n1 * 0.9));

  vec3 voidCol  = vec3(0.018, 0.020, 0.032);
  vec3 slateCol = vec3(0.042, 0.058, 0.095);
  vec3 cyanMist = vec3(0.00, 0.34, 0.44);
  vec3 voltMist = vec3(0.28, 0.34, 0.03);

  float dust = smoothstep(-0.15, 0.68, n1 * 0.65 + n2 * 0.45) * galacticPlane;
  vec3 col = mix(voidCol, slateCol, dust * 0.85);
  col += cyanMist * smoothstep(0.22, 0.85, n2) * galacticPlane * 0.16;
  col += voltMist * smoothstep(0.32, 0.9, -n1 * n2 + 0.25) * galacticPlane * 0.09;

  gl_FragColor = vec4(col, 1.0);
}
`;

// --- SOFT CIRCULAR STARFIELD SHADER (NO HARSH SQUARE PIXELS) ---
const STARFIELD_VERTEX_SHADER = /* glsl */ `
attribute float aSize;
attribute float aPhase;
varying vec3 vColor;
varying float vAlpha;
uniform float uTime;

void main() {
  vColor = color;
  vAlpha = 0.65 + 0.35 * sin(uTime * 1.4 + aPhase);
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * (220.0 / max(10.0, -mvPos.z)), 1.0, 6.5);
  gl_Position = projectionMatrix * mvPos;
}
`;

const STARFIELD_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;

void main() {
  float d = length(gl_PointCoord - vec2(0.5));
  if (d > 0.5) discard;
  float glow = exp(-d * d * 18.0);
  gl_FragColor = vec4(vColor * (0.85 + glow * 0.5), glow * vAlpha);
}
`;

// --- CENTRAL SONIC STAR (TURBULENT SOLAR PLASMA + HDR SELECTIVE BLOOM) ---
const STAR_VERTEX_SHADER = /* glsl */ `
${SIMPLEX_FBM_GLSL}
uniform float uTime;
uniform float uAudioBass;
varying vec3 vLocalPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
  vLocalPos = position;
  vec3 p = normalize(position);
  float swell = snoise(p * 2.1 + vec3(uTime * 0.28, -uTime * 0.2, uTime * 0.24));
  float disp = swell * (0.032 + uAudioBass * 0.12);
  vec3 displaced = position + normal * disp;
  vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const STAR_FRAGMENT_SHADER = /* glsl */ `
${SIMPLEX_FBM_GLSL}
uniform float uTime;
uniform float uAudioBass;
uniform float uAudioEnergy;
varying vec3 vLocalPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
  vec3 p = normalize(vLocalPos);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(vWorldNormal);

  // Fast 2-pass domain-warped solar convection (silky molten plasma at 2.5x lower GPU cost)
  float q = fbm(p * 2.0 + vec3(uTime * 0.08, -uTime * 0.05, uTime * 0.07));
  float plasma = fbm(p * 3.1 + vec3(q * 1.15) - vec3(0.0, uTime * 0.11, 0.0));
  float filaments = ridgedFbm(p * 4.0 + vec3(q * 0.8 + uTime * 0.09));

  float ndotv = max(dot(N, V), 0.0);
  float limbDark = pow(ndotv, 0.45);
  float fresnel = pow(1.0 - ndotv, 2.8);

  float heat = clamp(0.42 + plasma * 0.48 + filaments * 0.34 + uAudioBass * 0.2, 0.0, 1.35);

  vec3 cSunspot = vec3(0.35, 0.08, 0.02);
  vec3 cEmber   = vec3(0.98, 0.34, 0.08);
  vec3 cGold    = vec3(1.18, 0.96, 0.28);
  vec3 cCore    = vec3(1.55, 1.50, 1.18); // HDR > 1.0 drives silky selective UnrealBloomPass

  vec3 col = mix(cSunspot, cEmber, smoothstep(0.12, 0.46, heat));
  col = mix(col, cGold, smoothstep(0.42, 0.78, heat));
  col = mix(col, cCore, smoothstep(0.76, 1.15, heat));
  col *= (0.72 + 0.45 * limbDark);

  col += vec3(0.95, 1.12, 0.22) * fresnel * (0.95 + uAudioEnergy * 0.85);

  gl_FragColor = vec4(col, 1.0);
}
`;

// --- CINEMA-GRADE 128x128 PLANET SURFACE SHADER (MACRO FBM + ROUGHNESS + HDR ENV + TERMINATOR) ---
const PLANET_VERTEX_SHADER = /* glsl */ `
varying vec3 vLocalPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vModelCol0;
varying vec3 vModelCol1;
varying vec3 vModelCol2;

void main() {
  vLocalPos = position;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vModelCol0 = normalize(modelMatrix[0].xyz);
  vModelCol1 = normalize(modelMatrix[1].xyz);
  vModelCol2 = normalize(modelMatrix[2].xyz);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const PLANET_FRAGMENT_SHADER = /* glsl */ `
${SIMPLEX_FBM_GLSL}
uniform float uTime;
uniform float uStyle;
uniform float uHover;
uniform float uAudioEnergy;
uniform vec3 uAccent;
uniform vec3 uSecondary;
uniform vec3 uStarPos;
varying vec3 vLocalPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vModelCol0;
varying vec3 vModelCol1;
varying vec3 vModelCol2;

float sampleElevation(vec3 p) {
  if (uStyle < 0.5) {
    // 0: Volcanic obsidian tectonic continents & basalt plateaus
    float macro = fbm3(p * 1.75);
    float ridge = ridged2(p * 2.7 + vec3(macro * 0.45));
    return macro * 0.62 + ridge * 0.38;
  } else if (uStyle < 1.5) {
    // 1: Oceanic liquid-cyan world with smooth continental shelves & swells
    float shelf = fbm3(p * 1.85);
    float swell = snoise(p * 3.4 + vec3(0.0, uTime * 0.04, 0.0)) * 0.14;
    return shelf * 0.82 + swell;
  } else if (uStyle < 2.5) {
    // 2: Painterly ringed gas giant with domain-warped zonal bands
    float warp = snoise(p * 2.0 + vec3(uTime * 0.025, 0.0, -uTime * 0.02));
    float jet = sin(p.y * 8.5 + warp * 2.4);
    float swirl = fbm3(p * 3.2 + vec3(warp * 1.1));
    return jet * 0.42 + swirl * 0.24;
  } else if (uStyle < 3.5) {
    // 3: Sculpted metallic titanium tectonic armor & deep ember rifts
    float plates = fbm3(p * 1.9);
    float canyon = ridged2(p * 2.9 + vec3(plates * 0.35));
    return plates * 0.46 + canyon * 0.54;
  } else {
    // 4: Pulse Feed — sculpted acoustic resonance bands & electric signal canyons
    float flow = fbm3(p * 2.1 + vec3(uTime * 0.04, -uTime * 0.03, 0.0));
    float harmonic = sin(p.y * 12.0 + flow * 2.8 - uTime * 1.6) * 0.28;
    float crest = ridged2(p * 3.0 + vec3(flow * 0.55));
    return flow * 0.36 + crest * 0.42 + harmonic;
  }
}

// Subtle procedural space-environment reflection approximation matching our PMREM sky
vec3 sampleEnvSpec(vec3 R, float roughness) {
  float eq = exp(-pow(R.y * 2.8, 2.0));
  vec3 sky = mix(vec3(0.03, 0.04, 0.07), vec3(0.11, 0.18, 0.26), eq);
  float cyanRim = pow(max(0.0, R.x * 0.5 + 0.5), 3.0) * eq;
  sky += vec3(0.0, 0.35, 0.48) * cyanRim * (1.0 - roughness);
  return sky;
}

void main() {
  vec3 p = normalize(vLocalPos);
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uStarPos - vWorldPos);

  // Smooth object-space gradient bump normal (zero 2x2 screen-space dFdx/dFdy stippling).
  // Only the tangent-plane gradient matters, so 2 samples along a tangent basis give the
  // same result as 3 axis samples projected onto the sphere.
  float h0 = sampleElevation(p);
  float e = 0.026;
  vec3 t1 = normalize(cross(abs(p.y) > 0.98 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), p));
  vec3 t2 = cross(p, t1);
  float h1 = sampleElevation(p + t1 * e);
  float h2 = sampleElevation(p + t2 * e);
  vec3 tangentObjGrad = (t1 * (h1 - h0) + t2 * (h2 - h0)) / e;
  vec3 worldGrad =
    vModelCol0 * tangentObjGrad.x +
    vModelCol1 * tangentObjGrad.y +
    vModelCol2 * tangentObjGrad.z;
  float bumpAmp = (uStyle < 0.5) ? 0.16 : (uStyle < 1.5) ? 0.08 : (uStyle < 2.5) ? 0.05 : (uStyle < 3.5) ? 0.18 : 0.14;
  vec3 B = normalize(N - worldGrad * bumpAmp);

  float rawDiff = dot(B, L);
  float diff = smoothstep(-0.08, 0.92, rawDiff);
  float terminator = exp(-pow((rawDiff - 0.04) * 5.2, 2.0));
  vec3 H = normalize(L + V);
  float ndoth = max(dot(B, H), 0.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
  vec3 R = reflect(-V, B);

  vec3 albedo = vec3(0.12);
  vec3 emissive = vec3(0.0);
  float roughness = 0.65;
  float metallic = 0.1;

  if (uStyle < 0.5) {
    // 01 CAPTURE & UPLOAD — Obsidian volcanic crust with glowing HDR Acid-Volt magma rifts
    float fault = ridgedFbm(p * 3.0 + vec3(fbm(p * 1.8) * 0.7));
    float rift = smoothstep(0.68, 0.86, fault);
    vec3 obsidian = vec3(0.045, 0.052, 0.068);
    vec3 basalt   = vec3(0.15, 0.17, 0.21);
    vec3 highlands = vec3(0.26, 0.29, 0.32);
    albedo = mix(obsidian, basalt, smoothstep(-0.25, 0.32, h0));
    albedo = mix(albedo, highlands, smoothstep(0.35, 0.72, h0));
    roughness = mix(0.32, 0.82, smoothstep(-0.1, 0.5, h0));
    metallic = 0.28;
    float pulse = 0.88 + 0.18 * sin(uTime * 1.7 + h0 * 4.0) + uAudioEnergy * 0.45;
    emissive = mix(uAccent, vec3(1.25, 1.35, 0.75), rift) * pow(rift, 2.0) * 1.15 * pulse;
  } else if (uStyle < 1.5) {
    // LIQUID CYAN STYLE — Deep ocean & liquid-cyan archipelago with reflective water
    float seaLevel = 0.14;
    float isLand = smoothstep(seaLevel - 0.04, seaLevel + 0.06, h0);
    vec3 deepSea = vec3(0.015, 0.08, 0.17);
    vec3 shelfSea = vec3(0.02, 0.34, 0.52);
    vec3 shore   = vec3(0.16, 0.78, 0.90);
    vec3 continent = vec3(0.08, 0.14, 0.22);
    vec3 seaCol = mix(deepSea, shelfSea, smoothstep(-0.45, seaLevel, h0));
    seaCol = mix(seaCol, shore, smoothstep(seaLevel - 0.14, seaLevel, h0) * 0.65);
    albedo = mix(seaCol, continent, isLand);
    roughness = mix(0.16, 0.76, isLand);
    metallic = mix(0.35, 0.08, isLand);
    float wavePulse = pow(0.5 + 0.5 * sin(p.y * 18.0 + fbm(p * 2.6) * 3.5 - uTime * 1.4), 5.0);
    emissive = uAccent * wavePulse * (1.0 - isLand) * (0.24 + uAudioEnergy * 0.52);
  } else if (uStyle < 2.5) {
    // 02 REEL CINEMA — Silky Saturn/Jupiter zonal bands in midnight slate, cyan, rose-magenta & pale volt
    float warp = fbm(p * 2.1 + vec3(uTime * 0.025, 0.0, -uTime * 0.02));
    float lat = p.y * 5.8 + warp * 1.75;
    float b1 = 0.5 + 0.5 * sin(lat);
    float b2 = 0.5 + 0.5 * cos(lat * 1.65 + 0.9);
    float storm = smoothstep(0.45, 0.85, fbm(p * 3.6 + vec3(warp * 1.4)));
    vec3 midnight = vec3(0.06, 0.08, 0.15);
    vec3 cyanBand = vec3(0.09, 0.52, 0.72);
    vec3 roseBand = vec3(0.76, 0.16, 0.44);
    vec3 creamBand = vec3(0.78, 0.84, 0.88);
    albedo = mix(midnight, cyanBand, smoothstep(0.18, 0.82, b1));
    albedo = mix(albedo, roseBand, smoothstep(0.35, 0.9, b2) * 0.72);
    albedo = mix(albedo, creamBand, storm * 0.34);
    roughness = 0.58;
    metallic = 0.08;
    float eqRibbon = exp(-pow(p.y * 7.5 + sin(atan(p.z, p.x) * 4.0 + uTime * 1.1) * 0.22, 2.0));
    emissive = mix(uAccent, uSecondary, b1) * eqRibbon * (0.42 + uAudioEnergy * 0.75);
  } else if (uStyle < 3.5) {
    // 03 WAR ROOM — Brushed titanium armor crust & warm HDR ember command canyons
    float canyon = ridgedFbm(p * 3.1 + vec3(fbm(p * 1.8) * 0.5));
    float emberVein = smoothstep(0.70, 0.87, canyon);
    vec3 darkAlloy = vec3(0.07, 0.08, 0.11);
    vec3 titanium  = vec3(0.32, 0.36, 0.44);
    albedo = mix(darkAlloy, titanium, smoothstep(0.15, 0.68, canyon));
    roughness = mix(0.24, 0.52, emberVein);
    metallic = 0.78;
    emissive = mix(uAccent, vec3(1.3, 0.85, 0.3), emberVein) * pow(emberVein, 2.1) * (0.95 + uAudioEnergy * 0.35);
  } else {
    // 04 PULSE FEED — Obsidian broadcast core with electric-cyan (#00E5FF) & acid-volt (#D9FF00) kinetic pulse bands
    float swirl = fbm3(p * 2.4 + vec3(uTime * 0.055, -uTime * 0.04, uTime * 0.03));
    float ridge = ridged2(p * 3.4 + vec3(swirl * 0.78));
    float lon = atan(p.z, p.x);

    // Dual-layer kinetic bands: smooth electric-cyan helical streams + razor-sharp acid-volt beat pulses
    float cyanWave = 0.5 + 0.5 * cos(p.y * 9.5 - lon * 2.0 + uTime * 1.35 + swirl * 2.1);
    float cyanStream = smoothstep(0.46, 0.86, cyanWave);
    float voltWave = clamp(0.5 + 0.5 * sin(p.y * 15.0 + swirl * 3.1 - uTime * 2.35), 0.0001, 1.0);
    float voltPulse = pow(voltWave, 4.5) * smoothstep(0.28, 0.84, ridge);
    float eqBroadcast = exp(-pow(p.y * 6.8 + sin(lon * 3.0 - uTime * 1.6) * 0.24, 2.0));

    vec3 deepObsidian = vec3(0.025, 0.038, 0.072);
    vec3 electricSlate = vec3(0.055, 0.22, 0.34);
    vec3 brightCyan = vec3(0.04, 0.84, 0.99);

    albedo = mix(deepObsidian, electricSlate, smoothstep(-0.22, 0.52, h0));
    albedo = mix(albedo, brightCyan, cyanStream * 0.58 + eqBroadcast * 0.22);
    roughness = mix(0.15, 0.54, 1.0 - cyanStream);
    metallic = 0.48;

    float audioBoost = 0.9 + uAudioEnergy * 0.75 + uHover * 0.35;
    vec3 cyanGlow = uAccent * (cyanStream * 0.34 + eqBroadcast * 0.68);
    vec3 voltGlow = mix(uSecondary, vec3(1.18, 1.32, 0.42), voltPulse) * (voltPulse * 1.35 + eqBroadcast * pow(voltWave, 2.5) * 0.45);
    emissive = (cyanGlow + voltGlow) * audioBoost;
  }

  // Physically motivated Blinn-Phong + Environment Reflection + Rayleigh Terminator Scatter
  float specPower = mix(38.0, 14.0, roughness);
  float specStrength = mix(0.62, 0.14, roughness);
  vec3 starCol = vec3(1.12, 1.05, 0.92);
  vec3 envRefl = sampleEnvSpec(R, roughness) * mix(0.18, 0.65, metallic) * (0.35 + 0.65 * fresnel);

  vec3 diffuse = albedo * starCol * (0.065 + diff * 0.96);
  vec3 specular = mix(starCol, albedo, metallic * 0.5) * pow(ndoth, specPower) * specStrength * smoothstep(-0.02, 0.18, rawDiff);
  vec3 terminatorTint = uAccent * terminator * 0.16;
  vec3 rimColor = (uStyle >= 3.5)
    ? mix(uAccent, uSecondary, 0.32 + 0.32 * sin(p.y * 5.0 - uTime * 1.7))
    : uAccent;
  float rimEnergy = (uStyle >= 3.5)
    ? (0.82 + uHover * 0.65 + uAudioEnergy * 0.38)
    : (0.58 + uHover * 0.55 + uAudioEnergy * 0.25);
  vec3 rimScatter = rimColor * fresnel * rimEnergy * (0.38 + 0.62 * diff);

  vec3 col = diffuse + specular + envRefl + terminatorTint + emissive + rimScatter;
  gl_FragColor = vec4(col, 1.0);
}
`;

// --- TRANSLUCENT CLOUD / HAZE LAYER SHADER (DEPTH OVER PLANET SURFACE) ---
const CLOUD_FRAGMENT_SHADER = /* glsl */ `
${SIMPLEX_FBM_GLSL}
uniform float uTime;
uniform vec3 uTint;
uniform vec3 uStarPos;
uniform float uDensity;
varying vec3 vLocalPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
  vec3 p = normalize(vLocalPos);
  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uStarPos - vWorldPos);
  float diff = smoothstep(-0.12, 0.85, dot(N, L));

  float warp = fbm(p * 2.2 + vec3(uTime * 0.02, 0.0, -uTime * 0.015));
  float clouds = fbm(p * 3.4 + vec3(warp * 1.1));
  float alpha = smoothstep(0.18, 0.66, clouds) * uDensity * (0.14 + 0.86 * diff);
  if (alpha < 0.01) discard;
  vec3 col = mix(uTint * 0.45, vec3(0.96, 0.98, 1.0), diff * 0.72);
  gl_FragColor = vec4(col, alpha);
}
`;

// --- RAYLEIGH / FRESNEL BACKSIDE ATMOSPHERIC SCATTERING HALO ---
const ATMOSPHERE_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const ATMOSPHERE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uStarPos;
uniform float uHover;
uniform float uAudioEnergy;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uStarPos - vWorldPos);
  float d = clamp(-dot(N, V), 0.0, 1.0);
  float sunPhase = smoothstep(-0.35, 0.82, dot(N, L)) * 0.75 + 0.28;
  float scatter = pow(d, 3.1) * sunPhase * (0.9 + uHover * 0.45 + uAudioEnergy * 0.28);
  gl_FragColor = vec4(uColor * (1.15 + uHover * 0.35), clamp(scatter, 0.0, 0.86));
}
`;

// --- SATURN-STYLE PARTICLE / BAND RING SHADER WITH PLANET SHADOW ---
const RING_VERTEX_SHADER = /* glsl */ `
varying vec3 vLocalPos;
varying vec3 vWorldPos;
void main() {
  vLocalPos = position;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const RING_FRAGMENT_SHADER = /* glsl */ `
uniform float uInner;
uniform float uOuter;
uniform float uTime;
uniform float uOpacity;
uniform float uHover;
uniform float uAudioEnergy;
uniform float uPlanetRadius;
uniform vec3 uPlanetPos;
uniform vec3 uStarPos;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec3 vLocalPos;
varying vec3 vWorldPos;

void main() {
  float r = length(vLocalPos.xy);
  float t = (r - uInner) / max(0.001, (uOuter - uInner));
  if (t <= 0.0 || t >= 1.0) discard;

  float angle = atan(vLocalPos.y, vLocalPos.x);
  // Crisp Cassini-style ringlets + fine particle shimmer
  float fine = 0.5 + 0.5 * sin(t * 72.0);
  float mid  = 0.5 + 0.5 * sin(t * 21.0 + 0.6);
  float cassiniGap = smoothstep(0.015, 0.055, abs(t - 0.58)) * smoothstep(0.01, 0.032, abs(t - 0.28));
  float sparkle = 0.82 + 0.18 * sin(angle * 24.0 + t * 40.0 - uTime * 1.4);

  // Real geometric shadow cast by parent planet onto the ring away from the star
  vec3 toStar = normalize(uStarPos - vWorldPos);
  vec3 rel = vWorldPos - uPlanetPos;
  float proj = dot(rel, toStar);
  float shadow = 1.0;
  if (proj < 0.0) {
    float perpDist = length(rel - toStar * proj);
    shadow = smoothstep(uPlanetRadius * 0.94, uPlanetRadius * 1.06, perpDist);
  }

  float edge = smoothstep(0.0, 0.09, t) * smoothstep(1.0, 0.88, t);
  float alpha = edge * cassiniGap * (0.24 + 0.58 * (fine * 0.55 + mid * 0.45)) * sparkle;
  alpha *= (uOpacity + uHover * 0.22);

  vec3 col = mix(uColorA, uColorB, smoothstep(0.12, 0.88, t));
  col *= (0.32 + 0.68 * shadow) * (0.95 + uAudioEnergy * 0.42 + uHover * 0.25);

  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.9));
}
`;

// --- PROCEDURAL 64x64 MOON SHADER ---
const MOON_FRAGMENT_SHADER = /* glsl */ `
${SIMPLEX_FBM_GLSL}
uniform vec3 uAccent;
uniform vec3 uStarPos;
uniform float uHover;
uniform float uSelected;
varying vec3 vLocalPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vModelCol0;
varying vec3 vModelCol1;
varying vec3 vModelCol2;

float sampleMoonHeight(vec3 p) {
  return fbm3(p * 2.6) * 0.58 + ridged2(p * 3.2) * 0.42;
}

void main() {
  vec3 p = normalize(vLocalPos);
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uStarPos - vWorldPos);

  // Smooth object-space gradient bump normal (zero 2x2 dFdx/dFdy stippling), sampled
  // along a tangent basis: 2 extra samples instead of 3, same projected gradient.
  float n0 = sampleMoonHeight(p);
  float e = 0.026;
  vec3 t1 = normalize(cross(abs(p.y) > 0.98 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), p));
  vec3 t2 = cross(p, t1);
  float n1 = sampleMoonHeight(p + t1 * e);
  float n2 = sampleMoonHeight(p + t2 * e);
  vec3 tangentObjGrad = (t1 * (n1 - n0) + t2 * (n2 - n0)) / e;
  vec3 worldGrad =
    vModelCol0 * tangentObjGrad.x +
    vModelCol1 * tangentObjGrad.y +
    vModelCol2 * tangentObjGrad.z;
  vec3 bumpedN = normalize(N - worldGrad * 0.16);

  float rawDiff = dot(bumpedN, L);
  float diff = smoothstep(-0.08, 0.92, rawDiff);
  vec3 H = normalize(L + V);
  float ndoth = max(dot(bumpedN, H), 0.0);
  float spec = pow(ndoth, 38.0) * 0.18 * smoothstep(-0.02, 0.18, rawDiff);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);
  vec3 regolith = mix(vec3(0.11, 0.13, 0.17), vec3(0.42, 0.45, 0.52), smoothstep(-0.15, 0.72, n0));
  regolith = mix(regolith, uAccent, 0.16 + uSelected * 0.24);

  vec3 col =
    regolith * (0.12 + diff * 0.96) +
    vec3(1.05, 1.0, 0.92) * spec +
    uAccent * fresnel * (0.65 + uHover * 0.65 + uSelected * 0.72);
  gl_FragColor = vec4(col, 1.0);
}
`;

function styleIndex(style: PlanetShaderStyle): number {
  switch (style) {
    case "volcanic_volt":
      return 0;
    case "liquid_cyan":
      return 1;
    case "ringed_soundwave":
      return 2;
    case "metallic_ember":
      return 3;
    case "pulse_feed":
      return 4;
  }
}

function createOrbitLine(
  radius: number,
  color: string,
  opacity: number,
  tilt = 0
): THREE.LineLoop {
  const segments = 192;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({
    color: new THREE.Color(color),
    transparent: true,
    opacity,
  });
  const loop = new THREE.LineLoop(geo, mat);
  loop.rotation.x = tilt;
  return loop;
}

export function SolarSystemNav({
  activePlanet,
  activeMoon,
  onSelectPlanet,
  onSelectMoon,
  onStepBack,
  audioElement = null,
  audioActive = false,
  externalAudioEnergyRef,
  planetBadges,
  moonBadges,
  paused = false,
}: SolarSystemNavProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [engineMode, setEngineMode] = useState<"webgl" | "canvas2d">("webgl");
  const [hoveredPlanetId, setHoveredPlanetId] = useState<PlanetId | null>(null);
  const [hoveredMoonId, setHoveredMoonId] = useState<MoonId | null>(null);
  const labelHoveredPlanetRef = useRef<PlanetId | null>(null);
  const labelHoveredMoonRef = useRef<MoonId | null>(null);

  const starLabelRef = useRef<HTMLButtonElement | null>(null);
  const planetLabelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const moonLabelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const lastCanvasTouchNavMsRef = useRef<number>(0);

  const propsRef = useRef({
    activePlanet,
    activeMoon,
    onSelectPlanet,
    onSelectMoon,
    onStepBack,
    audioElement,
    audioActive,
    externalAudioEnergyRef,
    paused,
  });

  useEffect(() => {
    propsRef.current = {
      activePlanet,
      activeMoon,
      onSelectPlanet,
      onSelectMoon,
      onStepBack,
      audioElement,
      audioActive,
      externalAudioEnergyRef,
      paused,
    };
  }, [
    activePlanet,
    activeMoon,
    onSelectPlanet,
    onSelectMoon,
    onStepBack,
    audioElement,
    audioActive,
    externalAudioEnergyRef,
    paused,
  ]);

  useEffect(() => {
    if (!audioElement || !audioActive) return;
    const rig = ensureAudioRig(audioElement);
    if (rig && rig.ctx.state === "suspended") {
      rig.ctx.resume().catch(() => {});
    }
  }, [audioElement, audioActive]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      // antialias: false when EffectComposer is active to cut GPU fragment load significantly
      renderer = new THREE.WebGLRenderer({
        antialias: false,
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      renderer = null;
    }

    if (!renderer) {
      setEngineMode("canvas2d");
      const fallback = document.createElement("canvas");
      fallback.style.width = "100%";
      fallback.style.height = "100%";
      fallback.style.display = "block";
      fallback.setAttribute("data-spatial-engine", "canvas2d");
      container.innerHTML = "";
      container.appendChild(fallback);
      const ctx = fallback.getContext("2d");
      let raf = 0;
      const draw2d = (t: number) => {
        const w = container.clientWidth || window.innerWidth;
        const h = container.clientHeight || window.innerHeight;
        if (fallback.width !== w || fallback.height !== h) {
          fallback.width = w;
          fallback.height = h;
        }
        if (ctx) {
          ctx.fillStyle = "#06070B";
          ctx.fillRect(0, 0, w, h);
          const cx = w * 0.5;
          const cy = h * 0.5;
          const minDim = Math.min(w, h);
          const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, minDim * 0.16);
          g.addColorStop(0, "#FFFCE8");
          g.addColorStop(0.42, "#D9FF00");
          g.addColorStop(1, "rgba(255,77,28,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(cx, cy, minDim * 0.16, 0, Math.PI * 2);
          ctx.fill();
          SOLAR_PLANETS.forEach((p, idx) => {
            const rad = minDim * (0.17 + idx * 0.08);
            ctx.strokeStyle = `${p.accent}35`;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rad, rad * 0.55, 0, 0, Math.PI * 2);
            ctx.stroke();
            const ang = p.initialAngle + t * 0.0002 * (4 - idx);
            const px = cx + Math.cos(ang) * rad;
            const py = cy + Math.sin(ang) * rad * 0.55;
            ctx.fillStyle = p.accent;
            ctx.beginPath();
            ctx.arc(px, py, 11 + idx * 2, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        raf = requestAnimationFrame(draw2d);
      };
      raf = requestAnimationFrame(draw2d);
      return () => {
        cancelAnimationFrame(raf);
        fallback.remove();
      };
    }

    setEngineMode("webgl");
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    // Adaptive quality: phones / weak devices start lighter, then measured FPS drives resolution.
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowPower =
      Boolean(window.matchMedia?.("(pointer: coarse)").matches) ||
      (nav.hardwareConcurrency ?? 8) <= 4 ||
      (nav.deviceMemory ?? 8) <= 4;
    const maxPixelRatio = Math.min(window.devicePixelRatio || 1, lowPower ? 1.25 : 1.5);
    const minPixelRatio = Math.min(maxPixelRatio, lowPower ? 0.75 : 0.8);
    const bloomDivisor = lowPower ? 4 : 2;
    // Phones / weak GPUs compile the procedural shaders with one fewer noise octave.
    const noiseDefines: Record<string, string> = lowPower ? { LOW_Q: "" } : {};
    let pixelRatio = lowPower ? Math.min(1, maxPixelRatio) : maxPixelRatio;
    const clampedPixelRatio = pixelRatio;
    renderer.setPixelRatio(clampedPixelRatio);
    renderer.setSize(width, height);
    renderer.setClearColor(0x05060b, 1);
    // three.js reads every program's link status + info logs right after compiling, which
    // stalls the main thread until the GPU finishes. The shaders here are fixed, so only
    // pay for that check in development.
    renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.setAttribute("data-spatial-engine", "webgl");
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const initialAspect = width / Math.max(1, height);
    const camera = new THREE.PerspectiveCamera(
      initialAspect < 0.75 ? 58 : 42,
      initialAspect,
      0.1,
      320
    );
    camera.position.set(0, 18.5, initialAspect < 0.75 ? 68 : 37.5);

    // Procedural HDR environment map via PMREMGenerator
    const envRT = createProceduralSpaceEnvMap(renderer);
    scene.environment = envRT.texture;

    // Postprocessing pipeline: HalfFloat target + RenderPass + half-resolution selective UnrealBloomPass + OutputPass
    const renderTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * clampedPixelRatio)),
      Math.max(1, Math.floor(height * clampedPixelRatio)),
      {
        type: THREE.HalfFloatType,
        samples: 0,
      }
    );
    const composer = new EffectComposer(renderer, renderTarget);
    composer.setPixelRatio(clampedPixelRatio);
    composer.setSize(width, height);
    const renderPass = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(
        Math.max(1, Math.floor(width / bloomDivisor)),
        Math.max(1, Math.floor(height / bloomDivisor))
      ),
      0.4,
      0.52,
      0.78
    );
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);

    // Track disposable geometries, materials, textures for zero WebGL leaks
    const disposables: Array<{ dispose: () => void }> = [envRT, renderTarget];

    // 1. Pre-baked Volumetric Deep-Space Nebula Dome (1 texture fetch vs 8x 3D snoise per background pixel!)
    const nebulaTex = createNebulaSkyTexture();
    const nebulaGeo = new THREE.SphereGeometry(155, 32, 32);
    const nebulaMat = new THREE.MeshBasicMaterial({
      map: nebulaTex,
      side: THREE.BackSide,
      depthWrite: false,
    });
    const nebulaMesh = new THREE.Mesh(nebulaGeo, nebulaMat);
    scene.add(nebulaMesh);
    disposables.push(nebulaTex, nebulaGeo, nebulaMat);

    // 2. Multi-Depth Soft-Disc Chromatic Starfield
    const starCount = 2200;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    const starSizes = new Float32Array(starCount);
    const starPhases = new Float32Array(starCount);
    const starPalette = [
      new THREE.Color("#F7F7F2"),
      new THREE.Color("#CFE2FF"),
      new THREE.Color("#FFE9C2"),
      new THREE.Color("#00E5FF"),
      new THREE.Color("#D9FF00"),
    ];
    for (let i = 0; i < starCount; i++) {
      const r = 46 + Math.random() * 102;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      const roll = Math.random();
      const c =
        roll < 0.62
          ? starPalette[0]
          : roll < 0.8
            ? starPalette[1]
            : roll < 0.92
              ? starPalette[2]
              : roll < 0.97
                ? starPalette[3]
                : starPalette[4];
      const bright = 0.35 + Math.random() * 0.65;
      starCol[i * 3] = c.r * bright;
      starCol[i * 3 + 1] = c.g * bright;
      starCol[i * 3 + 2] = c.b * bright;
      starSizes[i] = 0.7 + Math.pow(Math.random(), 2.4) * 3.4;
      starPhases[i] = Math.random() * Math.PI * 2;
    }
    const starFieldGeo = new THREE.BufferGeometry();
    starFieldGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    starFieldGeo.setAttribute("color", new THREE.BufferAttribute(starCol, 3));
    starFieldGeo.setAttribute("aSize", new THREE.BufferAttribute(starSizes, 1));
    starFieldGeo.setAttribute("aPhase", new THREE.BufferAttribute(starPhases, 1));
    const starFieldUniforms = { uTime: { value: 0 } };
    const starFieldMat = new THREE.ShaderMaterial({
      vertexShader: STARFIELD_VERTEX_SHADER,
      fragmentShader: STARFIELD_FRAGMENT_SHADER,
      uniforms: starFieldUniforms,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const starPoints = new THREE.Points(starFieldGeo, starFieldMat);
    scene.add(starPoints);
    disposables.push(starFieldGeo, starFieldMat);

    // 3. Central Sonic Star (64x64 smooth-normal plasma + radial volumetric glow sprites + solar wind)
    const starUniforms = {
      uTime: { value: 0 },
      uAudioBass: { value: 0 },
      uAudioEnergy: { value: 0 },
    };
    const sunGeo = new THREE.SphereGeometry(2.15, 64, 64);
    const sunMat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERTEX_SHADER,
      fragmentShader: STAR_FRAGMENT_SHADER,
      uniforms: starUniforms,
      defines: { ...noiseDefines },
    });
    const sunMesh = new THREE.Mesh(sunGeo, sunMat);
    sunMesh.userData = { kind: "star" };
    scene.add(sunMesh);
    const legoSolar = mountSolarPlugins({ scene, camera, container, getActivePlanet: () => propsRef.current.activePlanet, getActiveMoon: () => propsRef.current.activeMoon }); // @lego
    disposables.push(sunGeo, sunMat);

    const innerGlowTex = createRadialGlowTexture(
      "rgba(255, 253, 232, 0.92)",
      "rgba(217, 255, 0, 0.34)",
      "rgba(255, 77, 28, 0.08)"
    );
    const innerGlowMat = new THREE.SpriteMaterial({
      map: innerGlowTex,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    });
    const innerCoronaSprite = new THREE.Sprite(innerGlowMat);
    innerCoronaSprite.scale.set(8.6, 8.6, 1);
    scene.add(innerCoronaSprite);

    const outerGlowTex = createRadialGlowTexture(
      "rgba(255, 224, 102, 0.22)",
      "rgba(0, 229, 255, 0.08)",
      "rgba(255, 77, 28, 0.02)"
    );
    const outerGlowMat = new THREE.SpriteMaterial({
      map: outerGlowTex,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });
    const outerCoronaSprite = new THREE.Sprite(outerGlowMat);
    outerCoronaSprite.scale.set(15.5, 15.5, 1);
    scene.add(outerCoronaSprite);
    disposables.push(innerGlowTex, innerGlowMat, outerGlowTex, outerGlowMat);

    // Subtle particle solar wind drifting outward from ENCORECUT CORE
    const windCount = 240;
    const windPositions = new Float32Array(windCount * 3);
    const windColors = new Float32Array(windCount * 3);
    const windSizes = new Float32Array(windCount);
    const windPhases = new Float32Array(windCount);
    const windDirs: Array<{ dir: THREE.Vector3; speed: number; radius: number }> =
      [];
    for (let i = 0; i < windCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = (Math.random() - 0.5) * 0.95;
      const dir = new THREE.Vector3(
        Math.cos(theta) * Math.cos(phi),
        Math.sin(phi),
        Math.sin(theta) * Math.cos(phi)
      ).normalize();
      const radius = 2.4 + Math.random() * 5.2;
      windDirs.push({ dir, speed: 0.55 + Math.random() * 0.85, radius });
      windPositions[i * 3] = dir.x * radius;
      windPositions[i * 3 + 1] = dir.y * radius;
      windPositions[i * 3 + 2] = dir.z * radius;
      const c = i % 3 === 0 ? new THREE.Color("#D9FF00") : new THREE.Color("#FFE499");
      windColors[i * 3] = c.r;
      windColors[i * 3 + 1] = c.g;
      windColors[i * 3 + 2] = c.b;
      windSizes[i] = 1.2 + Math.random() * 1.8;
      windPhases[i] = Math.random() * Math.PI * 2;
    }
    const windGeo = new THREE.BufferGeometry();
    windGeo.setAttribute("position", new THREE.BufferAttribute(windPositions, 3));
    windGeo.setAttribute("color", new THREE.BufferAttribute(windColors, 3));
    windGeo.setAttribute("aSize", new THREE.BufferAttribute(windSizes, 1));
    windGeo.setAttribute("aPhase", new THREE.BufferAttribute(windPhases, 1));
    const windMat = new THREE.ShaderMaterial({
      vertexShader: STARFIELD_VERTEX_SHADER,
      fragmentShader: STARFIELD_FRAGMENT_SHADER,
      uniforms: starFieldUniforms,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const solarWind = new THREE.Points(windGeo, windMat);
    scene.add(solarWind);
    disposables.push(windGeo, windMat);

    // 4. Build the 4 High-Craft Planets (64x64 smooth spheres + InstancedMesh ring particles + 32x32 moons)
    const sharedPlanetGeo = new THREE.SphereGeometry(1, 64, 64);
    const sharedCloudGeo = new THREE.SphereGeometry(1.018, 48, 48);
    const sharedAtmosGeo = new THREE.SphereGeometry(1.14, 64, 64);
    const sharedMoonGeo = new THREE.SphereGeometry(1, 32, 32);
    const sharedDustGeo = new THREE.IcosahedronGeometry(0.024, 0);
    disposables.push(
      sharedPlanetGeo,
      sharedCloudGeo,
      sharedAtmosGeo,
      sharedMoonGeo,
      sharedDustGeo
    );

    interface MoonRuntime {
      id: MoonId;
      planetId: PlanetId;
      orbitRadius: number;
      radius: number;
      angle: number;
      orbitSpeed: number;
      inclination: number;
      mesh: THREE.Mesh;
      orbitLine: THREE.LineLoop;
      uniforms: {
        uAccent: { value: THREE.Color };
        uStarPos: { value: THREE.Vector3 };
        uHover: { value: number };
        uSelected: { value: number };
      };
    }

    interface PlanetRuntime {
      id: PlanetId;
      orbitRadius: number;
      radius: number;
      angle: number;
      orbitSpeed: number;
      orbitTilt: number;
      group: THREE.Group;
      surfaceMesh: THREE.Mesh;
      cloudMesh: THREE.Mesh;
      orbitLine: THREE.LineLoop;
      ringUniforms: Array<{
        uTime: { value: number };
        uHover: { value: number };
        uAudioEnergy: { value: number };
        uPlanetPos: { value: THREE.Vector3 };
      }>;
      planetUniforms: {
        uTime: { value: number };
        uStyle: { value: number };
        uHover: { value: number };
        uAudioEnergy: { value: number };
        uAccent: { value: THREE.Color };
        uSecondary: { value: THREE.Color };
        uStarPos: { value: THREE.Vector3 };
      };
      cloudUniforms: {
        uTime: { value: number };
        uTint: { value: THREE.Color };
        uStarPos: { value: THREE.Vector3 };
        uDensity: { value: number };
      };
      atmosUniforms: {
        uColor: { value: THREE.Color };
        uStarPos: { value: THREE.Vector3 };
        uHover: { value: number };
        uAudioEnergy: { value: number };
      };
      moons: MoonRuntime[];
    }

    const planetRuntimes: PlanetRuntime[] = [];
    const planetDirectMeshes: THREE.Object3D[] = [];
    const orbitHitMeshes: THREE.Object3D[] = [];
    const starOrigin = new THREE.Vector3(0, 0, 0);

    for (const cfg of SOLAR_PLANETS) {
      const orbitLine = createOrbitLine(
        cfg.orbitRadius,
        cfg.accent,
        0.16,
        cfg.orbitTilt
      );
      scene.add(orbitLine);
      disposables.push(orbitLine.geometry, orbitLine.material as THREE.Material);

      const orbitHitGeo = new THREE.TorusGeometry(cfg.orbitRadius, 0.24, 8, 96);
      const orbitHitMat = new THREE.MeshBasicMaterial({ visible: false });
      const orbitHitMesh = new THREE.Mesh(orbitHitGeo, orbitHitMat);
      orbitHitMesh.rotation.x = Math.PI / 2 + cfg.orbitTilt;
      orbitHitMesh.userData = { kind: "planet", planetId: cfg.id };
      scene.add(orbitHitMesh);
      orbitHitMeshes.push(orbitHitMesh);
      disposables.push(orbitHitGeo, orbitHitMat);

      const group = new THREE.Group();
      scene.add(group);

      const planetUniforms = {
        uTime: { value: 0 },
        uStyle: { value: styleIndex(cfg.shaderStyle) },
        uHover: { value: 0 },
        uAudioEnergy: { value: 0 },
        uAccent: { value: new THREE.Color(cfg.accent) },
        uSecondary: { value: new THREE.Color(cfg.secondaryAccent) },
        uStarPos: { value: starOrigin },
      };

      const surfaceMat = new THREE.ShaderMaterial({
        vertexShader: PLANET_VERTEX_SHADER,
        fragmentShader: PLANET_FRAGMENT_SHADER,
        uniforms: planetUniforms,
        defines: { ...noiseDefines },
      });
      const surfaceMesh = new THREE.Mesh(sharedPlanetGeo, surfaceMat);
      surfaceMesh.scale.setScalar(cfg.radius);
      surfaceMesh.rotation.z = cfg.axialTilt;
      surfaceMesh.userData = { kind: "planet", planetId: cfg.id };
      group.add(surfaceMesh);
      planetDirectMeshes.push(surfaceMesh);
      disposables.push(surfaceMat);

      // Cloud / Haze Layer rotating slightly independently above the surface
      const cloudUniforms = {
        uTime: { value: 0 },
        uTint: { value: new THREE.Color(cfg.atmosphereColor) },
        uStarPos: { value: starOrigin },
        uDensity: {
          value:
            cfg.shaderStyle === "liquid_cyan"
              ? 0.42
              : cfg.shaderStyle === "ringed_soundwave"
                ? 0.26
                : cfg.shaderStyle === "pulse_feed"
                  ? 0.22
                  : 0.18,
        },
      };
      const cloudMat = new THREE.ShaderMaterial({
        vertexShader: PLANET_VERTEX_SHADER,
        fragmentShader: CLOUD_FRAGMENT_SHADER,
        uniforms: cloudUniforms,
        defines: { ...noiseDefines },
        transparent: true,
        depthWrite: false,
      });
      const cloudMesh = new THREE.Mesh(sharedCloudGeo, cloudMat);
      cloudMesh.scale.setScalar(cfg.radius);
      cloudMesh.rotation.z = cfg.axialTilt;
      group.add(cloudMesh);
      disposables.push(cloudMat);

      // Rayleigh / Fresnel BackSide Atmosphere Halo
      const atmosUniforms = {
        uColor: { value: new THREE.Color(cfg.atmosphereColor) },
        uStarPos: { value: starOrigin },
        uHover: { value: 0 },
        uAudioEnergy: { value: 0 },
      };
      const atmosMat = new THREE.ShaderMaterial({
        vertexShader: ATMOSPHERE_VERTEX_SHADER,
        fragmentShader: ATMOSPHERE_FRAGMENT_SHADER,
        uniforms: atmosUniforms,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      });
      const atmosMesh = new THREE.Mesh(sharedAtmosGeo, atmosMat);
      atmosMesh.scale.setScalar(cfg.radius);
      group.add(atmosMesh);
      disposables.push(atmosMat);

      const ringUniforms: PlanetRuntime["ringUniforms"] = [];
      if (cfg.rings) {
        for (const rCfg of cfg.rings) {
          const rUniforms = {
            uInner: { value: rCfg.innerRadius },
            uOuter: { value: rCfg.outerRadius },
            uTime: { value: 0 },
            uOpacity: { value: rCfg.opacity },
            uHover: { value: 0 },
            uAudioEnergy: { value: 0 },
            uPlanetRadius: { value: cfg.radius },
            uPlanetPos: { value: new THREE.Vector3() },
            uStarPos: { value: starOrigin },
            uColorA: { value: new THREE.Color(rCfg.colorA) },
            uColorB: { value: new THREE.Color(rCfg.colorB) },
          };
          const ringGeo = new THREE.RingGeometry(
            rCfg.innerRadius,
            rCfg.outerRadius,
            192,
            1
          );
          const ringMat = new THREE.ShaderMaterial({
            vertexShader: RING_VERTEX_SHADER,
            fragmentShader: RING_FRAGMENT_SHADER,
            uniforms: rUniforms,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: false,
          });
          const ringMesh = new THREE.Mesh(ringGeo, ringMat);
          ringMesh.rotation.x = rCfg.tiltX;
          ringMesh.rotation.z = rCfg.tiltZ;
          ringMesh.userData = { kind: "planet", planetId: cfg.id };
          group.add(ringMesh);
          planetDirectMeshes.push(ringMesh);
          ringUniforms.push(rUniforms);
          disposables.push(ringGeo, ringMat);

          // Batched InstancedMesh ring micro-particles (1 draw call per ringed plane)
          const dustCount = 96;
          const dustMat = new THREE.MeshStandardMaterial({
            color: new THREE.Color(rCfg.colorA),
            emissive: new THREE.Color(rCfg.colorB),
            emissiveIntensity: 0.35,
            roughness: 0.35,
            metalness: 0.55,
          });
          const dustInst = new THREE.InstancedMesh(
            sharedDustGeo,
            dustMat,
            dustCount
          );
          const dummy = new THREE.Object3D();
          for (let d = 0; d < dustCount; d++) {
            const ang = (d / dustCount) * Math.PI * 2 + (d % 7) * 0.13;
            const rad =
              rCfg.innerRadius +
              ((d * 37) % 100) / 100 * (rCfg.outerRadius - rCfg.innerRadius);
            dummy.position.set(
              Math.cos(ang) * rad,
              Math.sin(ang) * rad,
              ((d % 5) - 2) * 0.014
            );
            const sc = 0.55 + ((d * 17) % 10) * 0.09;
            dummy.scale.setScalar(sc);
            dummy.updateMatrix();
            dustInst.setMatrixAt(d, dummy.matrix);
          }
          dustInst.instanceMatrix.needsUpdate = true;
          dustInst.rotation.x = rCfg.tiltX;
          dustInst.rotation.z = rCfg.tiltZ;
          group.add(dustInst);
          disposables.push(dustMat, dustInst);
        }
      }

      const moons: MoonRuntime[] = [];
      for (const mCfg of cfg.moons) {
        const mOrbitLine = createOrbitLine(
          mCfg.orbitRadius,
          mCfg.accent,
          0.0,
          mCfg.inclination
        );
        group.add(mOrbitLine);
        disposables.push(
          mOrbitLine.geometry,
          mOrbitLine.material as THREE.Material
        );

        const mUniforms = {
          uAccent: { value: new THREE.Color(mCfg.accent) },
          uStarPos: { value: starOrigin },
          uHover: { value: 0 },
          uSelected: { value: 0 },
        };
        const mMat = new THREE.ShaderMaterial({
          vertexShader: PLANET_VERTEX_SHADER,
          fragmentShader: MOON_FRAGMENT_SHADER,
          uniforms: mUniforms,
          defines: { ...noiseDefines },
        });
        const mMesh = new THREE.Mesh(sharedMoonGeo, mMat);
        mMesh.scale.setScalar(mCfg.radius);
        mMesh.userData = {
          kind: "moon",
          planetId: cfg.id,
          moonId: mCfg.id,
        };
        group.add(mMesh);
        disposables.push(mMat);

        moons.push({
          id: mCfg.id,
          planetId: cfg.id,
          orbitRadius: mCfg.orbitRadius,
          radius: mCfg.radius,
          angle: mCfg.angleOffset,
          orbitSpeed: mCfg.orbitSpeed,
          inclination: mCfg.inclination,
          mesh: mMesh,
          orbitLine: mOrbitLine,
          uniforms: mUniforms,
        });
      }

      planetRuntimes.push({
        id: cfg.id,
        orbitRadius: cfg.orbitRadius,
        radius: cfg.radius,
        angle: cfg.initialAngle,
        orbitSpeed: cfg.orbitSpeed,
        orbitTilt: cfg.orbitTilt,
        group,
        surfaceMesh,
        cloudMesh,
        orbitLine,
        ringUniforms,
        planetUniforms,
        cloudUniforms,
        atmosUniforms,
        moons,
      });

      // Position planet & moons immediately on frame 0 so deep-link loads that start paused never flash at origin
      group.position.set(
        Math.cos(cfg.initialAngle) * cfg.orbitRadius,
        Math.sin(cfg.initialAngle) * cfg.orbitRadius * Math.sin(cfg.orbitTilt),
        Math.sin(cfg.initialAngle) * cfg.orbitRadius
      );
      for (const mr of moons) {
        mr.mesh.position.set(
          Math.cos(mr.angle) * mr.orbitRadius,
          Math.sin(mr.angle) * mr.orbitRadius * Math.sin(mr.inclination),
          Math.sin(mr.angle) * mr.orbitRadius
        );
      }
    }

    // Damped spring camera orbit / zoom state
    let systemYaw = 0.16;
    let focusYawOffset = 0;
    let userPitch = initialAspect < 0.75 ? 0.72 : 0.52;
    let userZoomScale = 1.0;
    let isPointerDown = false;
    let dragActivated = false;
    let maxPointerMove = 0;
    let downPointerType = "mouse";
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let lastY = 0;
    const activePointers = new Map<number, { x: number; y: number }>();
    let lastPinchDist: number | null = null;
    let wasPinching = false;

    let currentHoveredPlanet: PlanetId | null = null;
    let currentHoveredMoon: MoonId | null = null;

    const currentLookAt = new THREE.Vector3(0, 0, 0);
    const desiredLookAt = new THREE.Vector3(0, 0, 0);
    const desiredCamPos = new THREE.Vector3(0, 18.5, initialAspect < 0.75 ? 68 : 37.5);
    const tempWorld = new THREE.Vector3();
    const projVec = new THREE.Vector3();
    const pickProjVec = new THREE.Vector3();
    const scratchAnchor = new THREE.Vector3();
    const scratchCamOffset = new THREE.Vector3();
    const scratchForward = new THREE.Vector3();
    const scratchRight = new THREE.Vector3();
    const scratchUp = new THREE.Vector3();
    const worldUp = new THREE.Vector3(0, 1, 0);
    const scratchLabelWorld = new THREE.Vector3();
    const starLabelWorld = new THREE.Vector3(0, 2.75, 0);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    const updateNdc = (clientX: number, clientY: number) => {
      const rect = renderer!.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      return rect;
    };

    const projectWorldToClient = (
      worldPos: THREE.Vector3,
      rect: DOMRect
    ): { x: number; y: number; z: number } | null => {
      pickProjVec.copy(worldPos).project(camera);
      if (pickProjVec.z < -1 || pickProjVec.z > 1) return null;
      return {
        x: rect.left + (pickProjVec.x * 0.5 + 0.5) * rect.width,
        y: rect.top + (-pickProjVec.y * 0.5 + 0.5) * rect.height,
        z: pickProjVec.z,
      };
    };

    const pickTarget = (
      clientX: number,
      clientY: number,
      forgivingTouch = false
    ) => {
      const rect = updateNdc(clientX, clientY);
      raycaster.setFromCamera(pointerNdc, camera);

      const ap = propsRef.current.activePlanet;
      if (ap !== null) {
        // When zoomed into a planet, ONLY pick the active planet's moons so
        // tapping anywhere else deterministically triggers onStepBack().
        const activePr = planetRuntimes.find((p) => p.id === ap);
        if (!activePr) return null;
        const moonHits = raycaster.intersectObjects(
          activePr.moons.map((m) => m.mesh),
          false
        );
        for (const hit of moonHits) {
          const data = hit.object.userData as {
            kind?: string;
            planetId?: PlanetId;
            moonId?: MoonId;
          };
          if (data.kind === "moon" && data.planetId === ap && data.moonId) {
            return {
              kind: "moon" as const,
              planetId: data.planetId,
              moonId: data.moonId,
            };
          }
        }
        // Forgiving screen-space proximity halo so tiny 3D moons always have >=44px touch targets
        const moonTouchRadius = forgivingTouch ? 40 : 20;
        let bestMoon: { moonId: MoonId; dist: number; z: number } | null = null;
        for (const mr of activePr.moons) {
          mr.mesh.getWorldPosition(tempWorld);
          const sp = projectWorldToClient(tempWorld, rect);
          if (!sp) continue;
          const dist = Math.hypot(clientX - sp.x, clientY - sp.y);
          if (
            dist <= moonTouchRadius &&
            (!bestMoon ||
              dist < bestMoon.dist - 4 ||
              (Math.abs(dist - bestMoon.dist) <= 4 && sp.z < bestMoon.z))
          ) {
            bestMoon = { moonId: mr.id, dist, z: sp.z };
          }
        }
        if (bestMoon) {
          return {
            kind: "moon" as const,
            planetId: ap,
            moonId: bestMoon.moonId,
          };
        }
        return null;
      }

      // 1. Prioritize direct planet spheres & rings so orbit tori never steal taps
      const directHits = raycaster.intersectObjects(planetDirectMeshes, false);
      for (const hit of directHits) {
        const data = hit.object.userData as {
          kind?: string;
          planetId?: PlanetId;
        };
        if (data.kind === "planet" && data.planetId) {
          return { kind: "planet" as const, planetId: data.planetId };
        }
      }

      // 2. Forgiving 2D proximity hit-target for planets (critical on 390px mobile screens)
      const planetTouchRadius = forgivingTouch ? 40 : 22;
      let bestPlanet: { planetId: PlanetId; dist: number; z: number } | null =
        null;
      for (const pr of planetRuntimes) {
        const sp = projectWorldToClient(pr.group.position, rect);
        if (!sp) continue;
        const dist = Math.hypot(clientX - sp.x, clientY - sp.y);
        if (
          dist <= planetTouchRadius &&
          (!bestPlanet ||
            dist < bestPlanet.dist - 4 ||
            (Math.abs(dist - bestPlanet.dist) <= 4 && sp.z < bestPlanet.z))
        ) {
          bestPlanet = { planetId: pr.id, dist, z: sp.z };
        }
      }
      if (bestPlanet) {
        return { kind: "planet" as const, planetId: bestPlanet.planetId };
      }

      // 3. Central Sonic Star direct hit or touch halo
      const starHits = raycaster.intersectObject(sunMesh, false);
      if (starHits.length > 0) {
        return { kind: "star" as const };
      }
      if (forgivingTouch) {
        const starSp = projectWorldToClient(starOrigin, rect);
        if (starSp && Math.hypot(clientX - starSp.x, clientY - starSp.y) <= 36) {
          return { kind: "star" as const };
        }
      }

      // 4. Orbit line fallback for desktop mouse hover/click only (never steal mobile taps)
      if (!forgivingTouch) {
        const orbitHits = raycaster.intersectObjects(orbitHitMeshes, false);
        for (const hit of orbitHits) {
          const data = hit.object.userData as {
            kind?: string;
            planetId?: PlanetId;
          };
          if (data.kind === "planet" && data.planetId) {
            return { kind: "planet" as const, planetId: data.planetId };
          }
        }
      }

      return null;
    };

    const getPinchDistance = () => {
      const pts = Array.from(activePointers.values());
      if (pts.length < 2) return null;
      return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    };

    const onPointerDown = (e: PointerEvent) => {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      renderer!.domElement.setPointerCapture?.(e.pointerId);
      if (activePointers.size === 1) {
        isPointerDown = true;
        dragActivated = false;
        maxPointerMove = 0;
        downPointerType = e.pointerType || "mouse";
        wasPinching = false;
        lastPinchDist = null;
        downX = e.clientX;
        downY = e.clientY;
        lastX = e.clientX;
        lastY = e.clientY;
      } else if (activePointers.size >= 2) {
        isPointerDown = false;
        dragActivated = false;
        wasPinching = true;
        lastPinchDist = getPinchDistance();
      }
    };

    let lastRaycastMs = 0;
    let lastPointerX = -1;
    let lastPointerY = -1;

    const onPointerMove = (e: PointerEvent) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      // Smooth 2-finger pinch-to-zoom on touch screens
      if (activePointers.size >= 2) {
        const dist = getPinchDistance();
        if (dist !== null && lastPinchDist !== null && lastPinchDist > 8 && dist > 8) {
          const ratio = lastPinchDist / dist;
          userZoomScale = Math.max(0.65, Math.min(1.55, userZoomScale * ratio));
        }
        lastPinchDist = dist;
        return;
      }

      if (isPointerDown && activePointers.has(e.pointerId)) {
        const distFromDown = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (distFromDown > maxPointerMove) {
          maxPointerMove = distFromDown;
        }
        // Must equal the tap slop in handlePointerEnd: any move below the slop is
        // a tap (drag never activates), any move at/above it cancels the tap.
        const dragThreshold =
          (e.pointerType || downPointerType) === "touch" ? 20 : 8;
        if (!dragActivated) {
          if (distFromDown < dragThreshold) {
            // Stay completely steady during slight finger jitter so taps never drift off target
            return;
          }
          dragActivated = true;
          lastX = e.clientX;
          lastY = e.clientY;
          renderer!.domElement.style.cursor = "grabbing";
          return;
        }
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        if (propsRef.current.activePlanet !== null) {
          focusYawOffset -= dx * 0.0052;
        } else {
          systemYaw -= dx * 0.0052;
        }
        userPitch = Math.max(-0.42, Math.min(1.16, userPitch + dy * 0.0042));
        renderer!.domElement.style.cursor = "grabbing";
        return;
      }

      // Skip hover raycasts for touch pointers and throttle mouse hover raycasts to 40ms
      if (e.pointerType === "touch") return;
      const now = performance.now();
      if (
        Math.abs(e.clientX - lastPointerX) < 1 &&
        Math.abs(e.clientY - lastPointerY) < 1
      ) {
        return;
      }
      if (now - lastRaycastMs < 40) return;
      lastRaycastMs = now;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;

      const hit = pickTarget(e.clientX, e.clientY, false);
      const nextPlanet = hit && hit.kind === "planet" ? hit.planetId : null;
      const nextMoon = hit && hit.kind === "moon" ? hit.moonId : null;
      if (nextPlanet !== currentHoveredPlanet) {
        currentHoveredPlanet = nextPlanet;
        setHoveredPlanetId(nextPlanet);
      }
      if (nextMoon !== currentHoveredMoon) {
        currentHoveredMoon = nextMoon;
        setHoveredMoonId(nextMoon);
      }
      renderer!.domElement.style.cursor = hit ? "pointer" : "grab";
    };

    const handlePointerEnd = (e: PointerEvent, allowTap: boolean) => {
      const hadPointer = activePointers.has(e.pointerId);
      const wasSinglePointer = activePointers.size === 1 && hadPointer;
      const wasDrag = dragActivated;
      activePointers.delete(e.pointerId);

      if (activePointers.size < 2) {
        lastPinchDist = null;
      }
      if (activePointers.size === 1) {
        const remaining = Array.from(activePointers.values())[0];
        lastX = remaining.x;
        lastY = remaining.y;
        isPointerDown = true;
        dragActivated = true;
        return;
      }

      isPointerDown = false;
      dragActivated = false;
      renderer!.domElement.style.cursor = "grab";

      if (allowTap && wasSinglePointer && !wasPinching && !wasDrag) {
        const endDist = Math.hypot(e.clientX - downX, e.clientY - downY);
        const totalMove = Math.max(maxPointerMove, endDist);
        const isTouch = (e.pointerType || downPointerType) === "touch";
        const tapSlop = isTouch ? 20 : 8;
        if (totalMove < tapSlop) {
          if (legoSolar.handleTap(e.clientX, e.clientY, isTouch)) return; // @lego
          const hit =
            pickTarget(e.clientX, e.clientY, isTouch) ??
            pickTarget(downX, downY, isTouch);
          if (hit) {
            if (isTouch) {
              lastCanvasTouchNavMsRef.current = performance.now();
            }
            if (hit.kind === "moon") {
              propsRef.current.onSelectMoon(hit.planetId, hit.moonId);
            } else if (hit.kind === "planet") {
              propsRef.current.onSelectPlanet(hit.planetId);
            } else if (hit.kind === "star") {
              propsRef.current.onSelectPlanet(null);
            }
          } else if (
            propsRef.current.activePlanet ||
            propsRef.current.activeMoon
          ) {
            if (isTouch) {
              lastCanvasTouchNavMsRef.current = performance.now();
            }
            // Tapping empty space steps back one level smoothly!
            propsRef.current.onStepBack?.();
          }
        }
      }
      wasPinching = false;
    };

    const onPointerUp = (e: PointerEvent) => handlePointerEnd(e, true);
    const onPointerCancel = (e: PointerEvent) => handlePointerEnd(e, false);

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userZoomScale = Math.max(
        0.65,
        Math.min(1.55, userZoomScale + e.deltaY * 0.0007)
      );
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

    let sizeCacheDirty = true;
    const onResize = () => {
      if (!container || !renderer) return;
      const w = container.clientWidth || window.innerWidth;
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      const aspect = w / h;
      camera.aspect = aspect;
      camera.fov = aspect < 0.75 ? 58 : 42;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(pixelRatio);
      composer.setPixelRatio(pixelRatio);
      renderer.setSize(w, h);
      composer.setSize(w, h);
      bloomPass.resolution.set(
        Math.max(1, Math.floor(w / bloomDivisor)),
        Math.max(1, Math.floor(h / bloomDivisor))
      );
      sizeCacheDirty = true;
    };

    // Dynamic resolution: step the render scale down when frames drop, back up when there's headroom.
    let renderedFrames = 0;
    let throttledWindow = false;
    let highFpsStreak = 0;
    let lastScaleChangeMs = 0;
    let lastRenderMs = 0;
    // Last-resort tier for weak phones: if even the lowest render scale can't hold
    // ~30fps for a few seconds, skip the bloom post-process (renderer.render applies
    // the same tone mapping + sRGB output that OutputPass does, just without glow).
    let bloomEnabled = true;
    let slowAtFloorWindows = 0;
    const adaptResolution = (fps: number, nowMs: number) => {
      if (throttledWindow) return;
      if (bloomEnabled && pixelRatio <= minPixelRatio + 0.01) {
        slowAtFloorWindows = fps < 30 ? slowAtFloorWindows + 1 : 0;
        if (slowAtFloorWindows >= 3) {
          bloomEnabled = false;
          renderer?.domElement.setAttribute("data-solar-bloom", "off");
        }
      }
      if (nowMs - lastScaleChangeMs < 1500) return;
      let next = pixelRatio;
      if (fps < 45 && pixelRatio > minPixelRatio + 0.01) {
        next = Math.max(minPixelRatio, pixelRatio * (fps < 30 ? 0.8 : 0.9));
        highFpsStreak = 0;
      } else if (fps >= 57) {
        highFpsStreak++;
        if (highFpsStreak >= 4 && pixelRatio < maxPixelRatio - 0.01) {
          next = Math.min(maxPixelRatio, pixelRatio * 1.1);
          highFpsStreak = 0;
        }
      } else {
        highFpsStreak = 0;
      }
      if (Math.abs(next - pixelRatio) > 0.01) {
        pixelRatio = next;
        lastScaleChangeMs = nowMs;
        onResize();
        renderer?.domElement.setAttribute("data-solar-scale", pixelRatio.toFixed(2));
      }
    };

    // Anything that fully covers the scene (Go Live, mobile sheets, …) can declare
    // [data-covers-scene] ("mobile" = only below 768px) and the 3D stops drawing under it.
    let coveredCache = false;
    let coveredCheckedMs = 0;
    const isSceneCovered = (nowMs: number) => {
      if (nowMs - coveredCheckedMs < 250) return coveredCache;
      coveredCheckedMs = nowMs;
      const isMobile = (container.clientWidth || window.innerWidth) < 768;
      coveredCache = Array.from(document.querySelectorAll<HTMLElement>("[data-covers-scene]")).some(
        (el) => el.getAttribute("data-covers-scene") !== "mobile" || isMobile
      );
      return coveredCache;
    };
    window.addEventListener("resize", onResize);

    let lastFocusKey = "";
    let lastPlanetKey: PlanetId | null = null;
    let rafId = 0;
    let isPaused = false;
    let wasPropPaused = false;
    let frameCounter = 0;
    let fpsFrames = 0;
    let fpsWindowStart = performance.now();
    let lastFrameMs = performance.now();
    let elapsedSec = 0;
    let smoothBass = 0;
    let smoothEnergy = 0;

    // Cache last projected DOM coordinates & measured sizes to prevent 60fps layout thrashing
    const labelCache = new WeakMap<
      HTMLElement,
      { x: number; y: number; visible: boolean }
    >();
    const labelSizeCache = new WeakMap<
      HTMLElement,
      { w: number; h: number }
    >();

    interface ProjectedLabelItem {
      key: string;
      el: HTMLElement;
      anchorY: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }

    const hideLabel = (el: HTMLElement | null) => {
      if (!el) return;
      const prev = labelCache.get(el);
      if (!prev || prev.visible) {
        el.style.opacity = "0";
        el.style.pointerEvents = "none";
        labelCache.set(el, {
          x: prev?.x ?? -999,
          y: prev?.y ?? -999,
          visible: false,
        });
      }
    };

    const getLabelSize = (el: HTMLElement, refresh: boolean) => {
      const cached = labelSizeCache.get(el);
      if (cached && !refresh) return cached;
      const measured = {
        w: Math.max(40, el.offsetWidth || 120),
        h: Math.max(28, el.offsetHeight || 44),
      };
      labelSizeCache.set(el, measured);
      return measured;
    };

    const visibleLabelQueue: ProjectedLabelItem[] = [];

    const queueLabel = (
      key: string,
      el: HTMLElement | null,
      worldPos: THREE.Vector3,
      visible: boolean,
      w: number,
      h: number,
      safeTop: number,
      safeBottom: number,
      maxRight: number,
      padX: number,
      refreshSizes: boolean,
      yOffsetPx = 0
    ) => {
      if (!el) return;
      if (!visible) {
        hideLabel(el);
        return;
      }
      projVec.copy(worldPos).project(camera);
      const inFront = projVec.z >= -1 && projVec.z <= 1;
      const rawSx = (projVec.x * 0.5 + 0.5) * w;
      const rawSy = (-projVec.y * 0.5 + 0.5) * h + yOffsetPx;
      const { w: labelW, h: labelH } = getLabelSize(el, refreshSizes);
      const halfW = labelW * 0.5;
      const minSx = Math.min(w * 0.5, halfW + padX);
      const maxSx = Math.max(minSx, maxRight - halfW);
      const sx = Math.max(minSx, Math.min(maxSx, rawSx));
      const sy = Math.max(safeTop + labelH, Math.min(safeBottom, rawSy));
      const hasRightPanel =
        w >= 900 && Boolean(propsRef.current.activeMoon);
      const blockedByRightPanel = hasRightPanel && rawSx > w - 490;
      const onScreen =
        inFront &&
        rawSx >= -36 &&
        rawSx <= w + 36 &&
        rawSy > -20 &&
        rawSy < h + 24 &&
        !blockedByRightPanel;
      if (!onScreen) {
        hideLabel(el);
        return;
      }
      visibleLabelQueue.push({
        key,
        el,
        anchorY: rawSy,
        x: sx,
        y: sy,
        width: labelW,
        height: labelH,
      });
    };

    const flushResolvedLabels = (
      safeTop: number,
      safeBottom: number,
      starCoreAvoid?: { x: number; y: number; rx: number; ry: number } | null
    ) => {
      const n = visibleLabelQueue.length;
      if (n === 0) return;

      // Sort top-to-bottom deterministically by true projected Y
      visibleLabelQueue.sort(
        (a, b) => a.anchorY - b.anchorY || a.key.localeCompare(b.key)
      );

      // Keep planet labels clear of the blazing central Sonic Star core (critical on 390x844 portrait)
      const avoidStarCore = () => {
        if (!starCoreAvoid) return;
        const { x: scx, y: scy, rx, ry } = starCoreAvoid;
        for (let i = 0; i < n; i++) {
          const item = visibleLabelQueue[i];
          if (item.key === "star") continue;
          const halfW = item.width * 0.5;
          if (Math.abs(item.x - scx) >= halfW + rx) continue;
          const top = item.y - item.height;
          const bottom = item.y;
          const starTop = scy - ry;
          const starBottom = scy + ry;
          if (bottom > starTop && top < starBottom) {
            const centerY = (top + bottom) * 0.5;
            const aboveY = starTop - 6;
            const belowY = starBottom + 6 + item.height;
            const canGoAbove = aboveY >= safeTop + item.height;
            const canGoBelow = belowY <= safeBottom;
            if (centerY < scy && canGoAbove) {
              item.y = aboveY;
            } else if (canGoBelow) {
              item.y = belowY;
            } else if (canGoAbove) {
              item.y = aboveY;
            }
          }
        }
      };

      // Iterative 2D bounding-box de-overlap solver (N <= 5, ~0.005ms per frame)
      const gapX = 6;
      const gapY = 6;
      const resolvePairOverlaps = () => {
        for (let iter = 0; iter < 5; iter++) {
          let movedAny = false;
          for (let i = 0; i < n; i++) {
            const a = visibleLabelQueue[i];
            for (let j = i + 1; j < n; j++) {
              const b = visibleLabelQueue[j];
              if (Math.abs(a.x - b.x) >= (a.width + b.width) * 0.5 + gapX) {
                continue;
              }
              const overlap = a.y + gapY - (b.y - b.height);
              if (overlap > 0.1) {
                movedAny = true;
                const minAY = safeTop + a.height;
                const maxBY = safeBottom;
                const half = overlap * 0.5;
                const nextAY = Math.max(minAY, a.y - half);
                const pushedUp = a.y - nextAY;
                const remDown = overlap - pushedUp;
                const nextBY = Math.min(maxBY, b.y + remDown);
                const pushedDown = nextBY - b.y;
                const remUp = overlap - pushedUp - pushedDown;
                a.y = Math.max(minAY, nextAY - remUp);
                b.y = nextBY;
              }
            }
          }
          if (!movedAny) break;
        }
      };

      avoidStarCore();
      resolvePairOverlaps();
      avoidStarCore();

      // Re-sort by resolved Y before strict sweeps so chain-overlap elimination is monotonic
      visibleLabelQueue.sort(
        (a, b) => a.y - b.y || a.anchorY - b.anchorY || a.key.localeCompare(b.key)
      );

      // Final strict sweeps to eliminate any residual chain overlap
      for (let i = 0; i < n; i++) {
        const a = visibleLabelQueue[i];
        for (let j = i + 1; j < n; j++) {
          const b = visibleLabelQueue[j];
          if (Math.abs(a.x - b.x) < (a.width + b.width) * 0.5 + gapX) {
            const minBY = a.y + gapY + b.height;
            if (b.y < minBY) b.y = Math.min(safeBottom, minBY);
          }
        }
      }
      for (let j = n - 1; j >= 0; j--) {
        const b = visibleLabelQueue[j];
        for (let i = j - 1; i >= 0; i--) {
          const a = visibleLabelQueue[i];
          if (Math.abs(a.x - b.x) < (a.width + b.width) * 0.5 + gapX) {
            const maxAY = b.y - b.height - gapY;
            if (a.y > maxAY) a.y = Math.max(safeTop + a.height, maxAY);
          }
        }
      }

      // Commit transforms cleanly
      for (let i = 0; i < n; i++) {
        const item = visibleLabelQueue[i];
        const prev = labelCache.get(item.el);
        if (!prev || !prev.visible) {
          item.el.style.opacity = "1";
          item.el.style.pointerEvents = "auto";
        }
        if (
          !prev ||
          !prev.visible ||
          Math.abs(item.x - prev.x) >= 0.5 ||
          Math.abs(item.y - prev.y) >= 0.5
        ) {
          item.el.style.transform = `translate3d(${item.x.toFixed(1)}px, ${item.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
          labelCache.set(item.el, { x: item.x, y: item.y, visible: true });
        }
      }
      visibleLabelQueue.length = 0;
    };

    const animate = () => {
      if (isPaused) return;
      rafId = requestAnimationFrame(animate);
      frameCounter++;
      fpsFrames++;
      const nowMs = performance.now();
      if (nowMs - fpsWindowStart >= 1000) {
        const measuredFps = Math.round(
          (fpsFrames * 1000) / Math.max(1, nowMs - fpsWindowStart)
        );
        renderer?.domElement.setAttribute("data-solar-fps", String(measuredFps));
        const renderedFps = Math.round(
          (renderedFrames * 1000) / Math.max(1, nowMs - fpsWindowStart)
        );
        renderer?.domElement.setAttribute("data-solar-render-fps", String(renderedFps));
        adaptResolution(renderedFps, nowMs);
        fpsFrames = 0;
        renderedFrames = 0;
        throttledWindow = false;
        fpsWindowStart = nowMs;
      }
      if (propsRef.current.paused || isSceneCovered(nowMs)) {
        wasPropPaused = true;
        throttledWindow = true;
        return;
      }
      // Cap at ~60 fps: 120 Hz phones would otherwise render every frame twice.
      if (nowMs - lastRenderMs < 15.5) {
        return;
      }
      if (wasPropPaused) {
        wasPropPaused = false;
        lastFrameMs = nowMs;
        sizeCacheDirty = true;
      }
      // Mobile adaptive power-save: throttle 3D redraws & tone down bloom while a bottom sheet is open on small viewports
      const isMobileDrawerOpen =
        Boolean(propsRef.current.activeMoon) &&
        (container.clientWidth || window.innerWidth) < 768;
      if (isMobileDrawerOpen) throttledWindow = true;
      if (isMobileDrawerOpen && frameCounter % 3 !== 0) {
        return;
      }
      bloomPass.strength = isMobileDrawerOpen ? 0.16 : 0.4;

      const dt = Math.min(Math.max(0, (nowMs - lastFrameMs) / 1000), 0.05);
      lastFrameMs = nowMs;
      elapsedSec += dt;
      const t = elapsedSec;
      const {
        activePlanet: ap,
        activeMoon: am,
        audioElement: aEl,
        audioActive: aOn,
        externalAudioEnergyRef: extRef,
      } = propsRef.current;
      const extE = extRef?.current ?? 0;

      const w = container.clientWidth || window.innerWidth;
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      const aspect = w / h;
      const isPortrait = aspect < 0.75;
      const isCompact = w < 900;

      const focusKey = `${ap ?? "sys"}:${am ?? "none"}`;
      if (focusKey !== lastFocusKey) {
        lastFocusKey = focusKey;
        sizeCacheDirty = true;
        userZoomScale = 1.0;
        if (ap !== lastPlanetKey) {
          lastPlanetKey = ap;
          focusYawOffset = 0;
        }
        if (ap && !am) {
          userPitch = isPortrait ? 0.48 : 0.28;
        } else if (ap && am) {
          userPitch = isPortrait ? 0.22 : 0.2;
        } else {
          userPitch = isPortrait ? 0.72 : 0.52;
        }
      }

      // Live Web Audio API FFT sampling (plus optional Audio Lab audition energy)
      let targetBass = 0.07 + Math.sin(t * 1.9) * 0.03 + extE * 0.55;
      let targetEnergy = 0.1 + Math.cos(t * 1.5) * 0.03 + extE * 0.65;
      if (aEl && aOn) {
        const rig = ensureAudioRig(aEl);
        if (rig) {
          rig.analyser.getByteFrequencyData(rig.bins);
          let bSum = 0;
          let eSum = 0;
          for (let i = 0; i < 8; i++) bSum += rig.bins[i];
          for (let i = 0; i < Math.min(36, rig.bins.length); i++)
            eSum += rig.bins[i];
          targetBass = Math.max(targetBass, Math.min(1, bSum / (8 * 170)));
          targetEnergy = Math.max(targetEnergy, Math.min(1, eSum / (36 * 145)));
        }
      }
      smoothBass += (targetBass - smoothBass) * 0.16;
      smoothEnergy += (targetEnergy - smoothEnergy) * 0.14;

      // Update Nebula, Starfield, Sonic Star & Solar Wind
      nebulaMesh.rotation.y = t * 0.004;
      starFieldUniforms.uTime.value = t;
      starPoints.rotation.y = t * 0.005;

      starUniforms.uTime.value = t;
      starUniforms.uAudioBass.value = smoothBass;
      starUniforms.uAudioEnergy.value = smoothEnergy;
      sunMesh.rotation.y = t * 0.055;

      const coronaScale = 8.6 + smoothBass * 2.4;
      innerCoronaSprite.scale.set(coronaScale, coronaScale, 1);
      innerGlowMat.opacity = 0.78 + smoothEnergy * 0.2;
      const outerScale = 15.2 + smoothEnergy * 3.2;
      outerCoronaSprite.scale.set(outerScale, outerScale, 1);

      // Reduce background update overhead when camera is zoomed onto a Planet or Moon
      if (!ap || frameCounter % 2 === 0) {
        const windAttr = windGeo.getAttribute("position") as THREE.BufferAttribute;
        const windStep = ap ? dt * 2 : dt;
        for (let i = 0; i < windCount; i++) {
          const wd = windDirs[i];
          wd.radius += windStep * wd.speed * (0.7 + smoothBass * 1.8);
          if (wd.radius > 7.8) wd.radius = 2.25;
          const swirlAng = (wd.radius - 2.25) * 0.22;
          const cs = Math.cos(swirlAng);
          const sn = Math.sin(swirlAng);
          const rx = wd.dir.x * cs - wd.dir.z * sn;
          const rz = wd.dir.x * sn + wd.dir.z * cs;
          windAttr.setXYZ(
            i,
            rx * wd.radius,
            wd.dir.y * wd.radius,
            rz * wd.radius
          );
        }
        windAttr.needsUpdate = true;
      }

      // Update Planets & Moons
      let focusedPlanetRuntime: PlanetRuntime | null = null;
      let focusedMoonRuntime: MoonRuntime | null = null;

      for (const pr of planetRuntimes) {
        const isPlanetFocused = ap === pr.id;
        if (isPlanetFocused) focusedPlanetRuntime = pr;

        // Throttle off-focus background planets to half-rate when zoomed into another planet
        if (frameCounter > 1 && ap && !isPlanetFocused && frameCounter % 2 !== 0) {
          continue;
        }
        const effectiveDt = ap && !isPlanetFocused ? dt * 2 : dt;

        const speedFactor = ap ? (isPlanetFocused ? 0.025 : 0.14) : 1.0;
        pr.angle += pr.orbitSpeed * effectiveDt * speedFactor;

        const x = Math.cos(pr.angle) * pr.orbitRadius;
        // Match the drawn orbit rings: a three.js rotation.x = tilt transform maps
        // (cos a, sin a) to y = -sin(a)·R·sin(tilt), z = sin(a)·R·cos(tilt).
        const y =
          -Math.sin(pr.angle) * pr.orbitRadius * Math.sin(pr.orbitTilt);
        const z =
          Math.sin(pr.angle) * pr.orbitRadius * Math.cos(pr.orbitTilt);
        pr.group.position.set(x, y, z);

        pr.surfaceMesh.rotation.y += effectiveDt * (isPlanetFocused ? 0.12 : 0.18);
        pr.cloudMesh.rotation.y += effectiveDt * (isPlanetFocused ? 0.17 : 0.24);

        const hoverTarget =
          currentHoveredPlanet === pr.id ||
          labelHoveredPlanetRef.current === pr.id ||
          isPlanetFocused
            ? 1.0
            : 0.0;
        pr.planetUniforms.uTime.value = t;
        pr.planetUniforms.uHover.value +=
          (hoverTarget - pr.planetUniforms.uHover.value) * 0.12;
        pr.planetUniforms.uAudioEnergy.value = smoothEnergy;
        pr.cloudUniforms.uTime.value = t;
        pr.atmosUniforms.uHover.value = pr.planetUniforms.uHover.value;
        pr.atmosUniforms.uAudioEnergy.value = smoothEnergy;

        for (const ru of pr.ringUniforms) {
          ru.uTime.value = t;
          ru.uHover.value = pr.planetUniforms.uHover.value;
          ru.uAudioEnergy.value = smoothEnergy;
          ru.uPlanetPos.value.copy(pr.group.position);
        }

        const orbitMat = pr.orbitLine.material as THREE.LineBasicMaterial;
        const targetOrbitOpacity = ap
          ? isPlanetFocused
            ? 0.42
            : 0.05
          : currentHoveredPlanet === pr.id ||
              labelHoveredPlanetRef.current === pr.id
            ? 0.62
            : 0.16;
        orbitMat.opacity += (targetOrbitOpacity - orbitMat.opacity) * 0.12;

        for (const mr of pr.moons) {
          const isMoonFocused = isPlanetFocused && am === mr.id;
          if (isMoonFocused) focusedMoonRuntime = mr;

          const moonSpeedFactor = isMoonFocused
            ? 0.03
            : isPlanetFocused
              ? 0.24
              : 0.65;
          // Off-focus planets run at half frame rate and compensate via
          // effectiveDt — moons must use it too or they visibly slow to half
          // speed relative to their planet whenever another planet is focused.
          mr.angle += mr.orbitSpeed * effectiveDt * moonSpeedFactor;

          const mx = Math.cos(mr.angle) * mr.orbitRadius;
          // Same rotation.x = inclination mapping as the planet orbits.
          const my =
            -Math.sin(mr.angle) * mr.orbitRadius * Math.sin(mr.inclination);
          const mz =
            Math.sin(mr.angle) * mr.orbitRadius * Math.cos(mr.inclination);
          mr.mesh.position.set(mx, my, mz);
          mr.mesh.rotation.y += effectiveDt * 0.28;

          const mOrbitMat = mr.orbitLine.material as THREE.LineBasicMaterial;
          const targetMoonOrbitOp = isPlanetFocused
            ? isMoonFocused
              ? 0.52
              : 0.22
            : currentHoveredPlanet === pr.id
              ? 0.12
              : 0.0;
          mOrbitMat.opacity += (targetMoonOrbitOp - mOrbitMat.opacity) * 0.12;

          const mHoverTarget =
            currentHoveredMoon === mr.id || labelHoveredMoonRef.current === mr.id
              ? 1.0
              : 0.0;
          mr.uniforms.uHover.value +=
            (mHoverTarget - mr.uniforms.uHover.value) * 0.16;
          mr.uniforms.uSelected.value +=
            ((isMoonFocused ? 1.0 : 0.0) - mr.uniforms.uSelected.value) * 0.14;

          const targetScale = isPlanetFocused
            ? mr.radius * (isMoonFocused ? 1.24 : 1.08)
            : mr.radius * 0.72;
          const curS = mr.mesh.scale.x;
          mr.mesh.scale.setScalar(curS + (targetScale - curS) * 0.12);
        }
      }

      // Smooth damped spring camera framing + gentle cinematic micro-drift
      const driftX = Math.sin(t * 0.26) * 0.24;
      const driftY = Math.cos(t * 0.21) * 0.16;

      if (!focusedPlanetRuntime) {
        desiredLookAt.set(0, 0, 0);
        const baseDist = (isPortrait ? 68 : isCompact ? 49 : 37.5) * userZoomScale;
        const yaw = systemYaw + t * 0.022;
        desiredCamPos.set(
          Math.sin(yaw) * Math.cos(userPitch) * baseDist + driftX,
          Math.sin(userPitch) * baseDist + 1.4 + driftY,
          Math.cos(yaw) * Math.cos(userPitch) * baseDist
        );
      } else if (!focusedMoonRuntime) {
        const pPos = focusedPlanetRuntime.group.position;
        desiredLookAt.copy(pPos);
        const orbitSpan =
          focusedPlanetRuntime.moons[focusedPlanetRuntime.moons.length - 1]
            ?.orbitRadius ?? 3.2;
        const halfTanV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
        const halfTanH = halfTanV * Math.max(0.35, aspect);
        const minPortraitDist =
          (orbitSpan + 1.05) / Math.max(0.18, halfTanH * 0.88);
        const dist =
          (isPortrait
            ? Math.max(orbitSpan * 4.5, minPortraitDist)
            : isCompact
              ? orbitSpan * 3.2
              : orbitSpan * 2.5) * userZoomScale;
        // Orient camera tangentially (~70 deg off planet-to-sun axis / ~110 deg off sun-to-planet)
        // so the Sun side-lights the planet while deep space sits behind every label.
        const inwardYaw = Math.atan2(-pPos.x, -pPos.z);
        const yaw = inwardYaw + 1.22 + focusYawOffset;
        desiredCamPos.set(
          pPos.x + Math.sin(yaw) * Math.cos(userPitch) * dist + driftX * 0.4,
          pPos.y + Math.sin(userPitch) * dist + 0.5 + driftY * 0.4,
          pPos.z + Math.cos(yaw) * Math.cos(userPitch) * dist
        );
      } else {
        const pPos = focusedPlanetRuntime.group.position;
        focusedMoonRuntime.mesh.getWorldPosition(tempWorld);
        if (isCompact) {
          scratchAnchor.copy(pPos);
        } else {
          scratchAnchor.lerpVectors(pPos, tempWorld, 0.36);
        }
        const dist =
          (focusedPlanetRuntime.radius * (isPortrait ? 7.2 : isCompact ? 6.8 : 6.2) + 2.1) *
          userZoomScale;
        const inwardYaw = Math.atan2(-pPos.x, -pPos.z);
        const yaw = inwardYaw + 1.22 + focusYawOffset;

        scratchCamOffset.set(
          Math.sin(yaw) * Math.cos(userPitch) * dist + driftX * 0.25,
          Math.sin(userPitch) * dist + 0.4 + driftY * 0.25,
          Math.cos(yaw) * Math.cos(userPitch) * dist
        );
        desiredCamPos.copy(scratchAnchor).add(scratchCamOffset);

        scratchForward.subVectors(scratchAnchor, desiredCamPos).normalize();
        scratchRight.crossVectors(scratchForward, worldUp).normalize();
        scratchUp.crossVectors(scratchRight, scratchForward).normalize();

        desiredLookAt.copy(scratchAnchor);
        if (isCompact) {
          desiredLookAt.addScaledVector(scratchUp, -dist * 0.26);
        } else {
          desiredLookAt.addScaledVector(scratchRight, dist * 0.26);
        }
      }

      const lerpAlpha = 1 - Math.exp(-5.8 * dt);
      camera.position.lerp(desiredCamPos, lerpAlpha);
      currentLookAt.lerp(desiredLookAt, lerpAlpha);
      camera.lookAt(currentLookAt);

      if (bloomEnabled) {
        composer.render();
      } else {
        renderer!.render(scene, camera);
      }
      renderedFrames++;
      lastRenderMs = nowMs;

      // Project & de-overlap borderless editorial spatial labels at 60fps
      const padX = isCompact ? 10 : 14;
      const safeTop = ap ? (isCompact ? 108 : 96) : isCompact ? 94 : 76;
      const safeBottom = !ap
        ? isCompact
          ? h - 196
          : h - 168
        : isCompact
          ? am
            ? Math.max(180, h * 0.37)
            : h - 118
          : h - 104;
      const hasRightPanel = w >= 900 && Boolean(am);
      const maxRight = hasRightPanel ? w - 515 : w - padX;
      const refreshSizes = sizeCacheDirty || frameCounter % 15 === 0;
      sizeCacheDirty = false;
      visibleLabelQueue.length = 0;

      let starCoreAvoid: { x: number; y: number; rx: number; ry: number } | null =
        null;
      if (!ap) {
        projVec.copy(starOrigin).project(camera);
        if (projVec.z >= -1 && projVec.z <= 1) {
          const coreR = isPortrait ? 34 : 44;
          starCoreAvoid = {
            x: (projVec.x * 0.5 + 0.5) * w,
            y: (-projVec.y * 0.5 + 0.5) * h,
            rx: coreR,
            ry: coreR,
          };
        }
      }

      queueLabel(
        "star",
        starLabelRef.current,
        starLabelWorld,
        !ap,
        w,
        h,
        safeTop,
        safeBottom,
        maxRight,
        padX,
        refreshSizes,
        -4
      );

      for (const pr of planetRuntimes) {
        const isPlanetFocused = ap === pr.id;
        scratchLabelWorld.set(
          pr.group.position.x,
          pr.group.position.y + pr.radius + 0.65,
          pr.group.position.z
        );
        const showPlanetLabel = !ap || (isPlanetFocused && !am);
        queueLabel(
          `planet:${pr.id}`,
          planetLabelRefs.current[pr.id] ?? null,
          scratchLabelWorld,
          showPlanetLabel,
          w,
          h,
          safeTop,
          safeBottom,
          maxRight,
          padX,
          refreshSizes,
          -2
        );

        for (const mr of pr.moons) {
          mr.mesh.getWorldPosition(tempWorld);
          tempWorld.y += mr.radius + 0.38;
          const showMoonLabel =
            isPlanetFocused && (!am || (!isCompact && am !== null));
          queueLabel(
            `moon:${mr.id}`,
            moonLabelRefs.current[mr.id] ?? null,
            tempWorld,
            showMoonLabel,
            w,
            h,
            safeTop,
            safeBottom,
            maxRight,
            padX,
            refreshSizes,
            -2
          );
        }
      }

      legoSolar.update(performance.now()); // @lego
      flushResolvedLabels(safeTop, safeBottom, starCoreAvoid);
    };

    // Pause requestAnimationFrame completely when browser tab is hidden
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        isPaused = true;
        cancelAnimationFrame(rafId);
      } else {
        if (isPaused) {
          isPaused = false;
          lastFrameMs = performance.now();
          rafId = requestAnimationFrame(animate);
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // Compile every shader program up front without blocking the main thread
    // (KHR_parallel_shader_compile where available). Compiling lazily on the first
    // frame froze phones for seconds; the canvas shows its clear colour meanwhile.
    const startLoop = () => {
      // Unmounted / hidden while compiling, or the visibility handler already restarted the loop.
      if (isPaused || rafId) return;
      if (document.visibilityState !== "hidden") {
        lastFrameMs = performance.now();
        rafId = requestAnimationFrame(animate);
      } else {
        isPaused = true;
      }
    };
    renderer.compileAsync(scene, camera).then(startLoop, startLoop);

    return () => {
      isPaused = true;
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      renderer?.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer?.domElement.removeEventListener("wheel", onWheel);
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          // Ignore double-dispose
        }
      }
      legoSolar.dispose(); // @lego
      bloomPass.dispose();
      composer.dispose();
      renderer?.dispose();
      renderer?.domElement.remove();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-0 overflow-hidden bg-[#05060B]"
      data-solar-engine={engineMode}
      data-solar-planet={activePlanet ?? "system"}
      data-solar-moon={activeMoon ?? "none"}
    >
      <div ref={containerRef} className="h-full w-full touch-none" />

      {/* BORDERLESS EDITORIAL SPATIAL TYPOGRAPHY LABELS + 1PX LEADER LINES (ZERO BOXES) */}
      <div
        aria-hidden={paused}
        className={`pointer-events-none fixed inset-0 z-10 overflow-hidden transition-opacity duration-200 ${
          paused ? "invisible opacity-0" : "visible opacity-100"
        }`}
      >
        {/* Central Sonic Star Editorial Callout */}
        <button
          ref={starLabelRef}
          type="button"
          onClick={() => {
            if (performance.now() - lastCanvasTouchNavMsRef.current < 350) return;
            onSelectPlanet(null);
          }}
          style={{
            opacity: 0,
            willChange: "transform, opacity",
            textShadow:
              "0 1px 3px rgba(5,6,11,0.98), 0 0 10px rgba(5,6,11,0.95), 0 2px 18px rgba(5,6,11,0.92), 0 0 28px rgba(5,6,11,0.85)",
          }}
          className="group fixed top-0 left-0 flex min-h-[44px] flex-col items-center justify-end px-2 cursor-pointer sm:min-h-0 sm:px-0"
        >
          <span className="font-mono-tech text-[9px] font-semibold tracking-[0.34em] uppercase text-[#D9FF00]/90 transition-colors group-hover:text-[#D9FF00]">
            ENCORECUT CORE
          </span>
          <span
            className="mt-1.5 block h-5 w-px"
            style={{
              background:
                "linear-gradient(180deg, rgba(217,255,0,0.65) 0%, rgba(217,255,0,0) 100%)",
            }}
          />
        </button>

        {/* 4 Borderless Planet Editorial Labels with 1px Spatial Leader Lines */}
        {SOLAR_PLANETS.map((planet) => {
          const isHovered = hoveredPlanetId === planet.id;
          const isFocused = activePlanet === planet.id;
          const badge = planetBadges?.[planet.id];
          return (
            <button
              key={planet.id}
              ref={(el) => {
                planetLabelRefs.current[planet.id] = el;
              }}
              type="button"
              onClick={() => {
                if (performance.now() - lastCanvasTouchNavMsRef.current < 350)
                  return;
                onSelectPlanet(planet.id);
              }}
              onMouseEnter={() => {
                labelHoveredPlanetRef.current = planet.id;
                setHoveredPlanetId(planet.id);
              }}
              onMouseLeave={() => {
                if (labelHoveredPlanetRef.current === planet.id) {
                  labelHoveredPlanetRef.current = null;
                }
                setHoveredPlanetId((cur) => (cur === planet.id ? null : cur));
              }}
              onFocus={() => {
                labelHoveredPlanetRef.current = planet.id;
                setHoveredPlanetId(planet.id);
              }}
              onBlur={() => {
                if (labelHoveredPlanetRef.current === planet.id) {
                  labelHoveredPlanetRef.current = null;
                }
                setHoveredPlanetId((cur) => (cur === planet.id ? null : cur));
              }}
              data-planet-trigger={planet.id}
              style={{
                opacity: 0,
                willChange: "transform, opacity",
                textShadow:
                  "0 1px 3px rgba(5,6,11,0.98), 0 0 10px rgba(5,6,11,0.95), 0 2px 18px rgba(5,6,11,0.92), 0 0 28px rgba(5,6,11,0.85)",
              }}
              className="group fixed top-0 left-0 flex min-h-[44px] flex-col items-center justify-end px-2 cursor-pointer sm:min-h-0 sm:px-0"
            >
              <div className="flex max-w-[calc(100vw-24px)] items-baseline gap-1.5 whitespace-nowrap sm:max-w-none sm:gap-2">
                <span
                  className="font-mono-tech text-[9px] font-bold tracking-[0.14em] sm:text-[10px] sm:tracking-[0.18em]"
                  style={{ color: planet.accent }}
                >
                  {planet.code}
                </span>
                <span
                  className={`text-[11px] font-semibold tracking-[0.12em] uppercase transition-all sm:text-[12px] sm:tracking-[0.18em] ${
                    isHovered || isFocused
                      ? "text-white"
                      : "text-[#F7F7F2]/92 group-hover:text-white"
                  }`}
                >
                  {planet.label}
                </span>
                {badge && (
                  <span
                    className="max-w-[118px] truncate font-mono-tech text-[8px] tracking-[0.08em] uppercase opacity-85 sm:max-w-none sm:text-[9px] sm:tracking-[0.12em]"
                    style={{ color: planet.accent }}
                  >
                    · {badge}
                  </span>
                )}
              </div>
              <span
                className={`block max-w-[240px] truncate font-mono-tech text-[9px] tracking-[0.1em] text-[#F7F7F2]/80 transition-all duration-200 ${
                  isHovered || isFocused
                    ? "mt-0.5 max-h-4 opacity-100"
                    : "mt-0 max-h-0 overflow-hidden opacity-0"
                }`}
              >
                {planet.subtitle}
              </span>
              <span
                className="mt-1 block h-px transition-all duration-200"
                style={{
                  width: isHovered || isFocused ? "100%" : "28%",
                  backgroundColor: planet.accent,
                  opacity: isHovered || isFocused ? 0.9 : 0.45,
                }}
              />
              <span
                className="block h-5 w-px"
                style={{
                  background: `linear-gradient(180deg, ${planet.accent} 0%, transparent 100%)`,
                  opacity: isHovered || isFocused ? 0.95 : 0.55,
                }}
              />
            </button>
          );
        })}

        {/* Borderless Orbiting Moon Editorial Labels with 1px Spatial Leader Lines */}
        {SOLAR_PLANETS.flatMap((planet) =>
          planet.moons.map((moon) => {
            const isSelected = activeMoon === moon.id;
            const isHovered = hoveredMoonId === moon.id;
            const badge = moonBadges?.[moon.id];
            return (
              <button
                key={moon.id}
                ref={(el) => {
                  moonLabelRefs.current[moon.id] = el;
                }}
                type="button"
                onClick={() => {
                  if (performance.now() - lastCanvasTouchNavMsRef.current < 350)
                    return;
                  onSelectMoon(planet.id, moon.id);
                }}
                onMouseEnter={() => {
                  labelHoveredMoonRef.current = moon.id;
                  setHoveredMoonId(moon.id);
                }}
                onMouseLeave={() => {
                  if (labelHoveredMoonRef.current === moon.id) {
                    labelHoveredMoonRef.current = null;
                  }
                  setHoveredMoonId((cur) => (cur === moon.id ? null : cur));
                }}
                onFocus={() => {
                  labelHoveredMoonRef.current = moon.id;
                  setHoveredMoonId(moon.id);
                }}
                onBlur={() => {
                  if (labelHoveredMoonRef.current === moon.id) {
                    labelHoveredMoonRef.current = null;
                  }
                  setHoveredMoonId((cur) => (cur === moon.id ? null : cur));
                }}
                data-moon-trigger={moon.id}
                style={{
                  opacity: 0,
                  willChange: "transform, opacity",
                  textShadow:
                    "0 1px 3px rgba(5,6,11,0.98), 0 0 10px rgba(5,6,11,0.95), 0 2px 18px rgba(5,6,11,0.92), 0 0 28px rgba(5,6,11,0.85)",
                }}
                className="group fixed top-0 left-0 flex min-h-[44px] flex-col items-center justify-end px-2 cursor-pointer sm:min-h-0 sm:px-0"
              >
                <div className="flex max-w-[calc(100vw-24px)] items-baseline gap-1 whitespace-nowrap sm:max-w-none sm:gap-1.5">
                  <span
                    className="font-mono-tech text-[9px] font-bold tracking-[0.12em] sm:tracking-[0.16em]"
                    style={{ color: moon.accent }}
                  >
                    {moon.shortTag}
                  </span>
                  <span
                    className={`text-[10px] font-semibold tracking-[0.1em] uppercase transition-colors sm:text-[11px] sm:tracking-[0.14em] ${
                      isSelected || isHovered
                        ? "text-white"
                        : "text-[#F7F7F2]/88 group-hover:text-white"
                    }`}
                  >
                    {moon.label}
                  </span>
                  {badge && (
                    <span
                      className="font-mono-tech text-[8px] uppercase opacity-85 sm:text-[9px]"
                      style={{ color: moon.accent }}
                    >
                      ({badge})
                    </span>
                  )}
                </div>
                <span
                  className="mt-1 block h-px transition-all duration-200"
                  style={{
                    width: isSelected || isHovered ? "100%" : "24%",
                    backgroundColor: moon.accent,
                    opacity: isSelected || isHovered ? 0.95 : 0.4,
                  }}
                />
                <span
                  className="block h-4 w-px"
                  style={{
                    background: `linear-gradient(180deg, ${moon.accent} 0%, transparent 100%)`,
                    opacity: isSelected || isHovered ? 0.95 : 0.5,
                  }}
                />
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
