import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";

const BRAND_THEME_RAW = fs.readFileSync(
  path.join(process.cwd(), "src", "lib", "brand-theme.json"),
  "utf-8"
);
const BRAND_THEME = JSON.parse(BRAND_THEME_RAW);
const THEME_HASH = crypto
  .createHash("sha1")
  .update(BRAND_THEME_RAW)
  .digest("hex")
  .slice(0, 10);

const SCENE_CACHE_DIR = path.join(
  process.cwd(),
  "data",
  "runtime",
  "scene-cache"
);

const DEFAULT_SPONSORS = [
  { name: "COCA-COLA", bg: BRAND_THEME.coral, fg: BRAND_THEME.ink },
  { name: "BANCA TRANSILVANIA", bg: BRAND_THEME.volt, fg: BRAND_THEME.ink },
  { name: "EMAG", bg: BRAND_THEME.cyan, fg: BRAND_THEME.ink },
  { name: "BUMBU", bg: BRAND_THEME.coral, fg: BRAND_THEME.ink },
  { name: "URSUS", bg: BRAND_THEME.volt, fg: BRAND_THEME.ink },
];

const SPONSOR_DOT_COLORS = {
  "COCA-COLA": BRAND_THEME.coral,
  "BANCA TRANSILVANIA": BRAND_THEME.volt,
  EMAG: BRAND_THEME.cyan,
  BUMBU: BRAND_THEME.magenta,
  URSUS: BRAND_THEME.volt,
};

let cachedFonts = null;

function loadBundledFonts() {
  if (cachedFonts) return cachedFonts;
  const root = process.cwd();
  const w500 = fs.readFileSync(
    path.join(
      root,
      "node_modules",
      "@fontsource",
      "space-grotesk",
      "files",
      "space-grotesk-latin-500-normal.woff"
    )
  );
  const w700 = fs.readFileSync(
    path.join(
      root,
      "node_modules",
      "@fontsource",
      "space-grotesk",
      "files",
      "space-grotesk-latin-700-normal.woff"
    )
  );
  const fonts = [
    { name: "Space Grotesk", data: w500, weight: 500, style: "normal" },
    { name: "Space Grotesk", data: w700, weight: 700, style: "normal" },
  ];
  try {
    const mono700 = fs.readFileSync(
      path.join(
        root,
        "node_modules",
        "@fontsource",
        "jetbrains-mono",
        "files",
        "jetbrains-mono-latin-700-normal.woff"
      )
    );
    fonts.push({
      name: "JetBrains Mono",
      data: mono700,
      weight: 700,
      style: "normal",
    });
  } catch {
    // Space Grotesk fallback is always loaded
  }
  cachedFonts = fonts;
  return fonts;
}

/**
 * High-Energy Brand Artist Profiles — sourced directly from src/lib/brand-theme.json
 * Canvas #07070A / #101118, Acid Volt #D9FF00, Hyper Coral #FF4D1C, Electric Cyan #00E5FF, Hot Magenta #FF2A85.
 */
export function resolveArtistProfile(artistName = "") {
  const lower = artistName.toLowerCase();
  if (lower.includes("motans")) {
    return {
      key: "the_motans",
      primary: BRAND_THEME.volt,
      secondary: BRAND_THEME.cyan,
      halo: BRAND_THEME.volt,
      skyTop: BRAND_THEME.canvas,
      skyMid: BRAND_THEME.charcoal,
      ambientLeft: BRAND_THEME.volt,
      ambientRight: BRAND_THEME.cyan,
      laserA: BRAND_THEME.volt,
      laserB: BRAND_THEME.cyan,
      strobeColor: BRAND_THEME.volt,
      bpmLabel: "118 BPM",
      bpmPulse: 2,
    };
  }
  if (lower.includes("inna")) {
    return {
      key: "inna",
      primary: BRAND_THEME.magenta,
      secondary: BRAND_THEME.volt,
      halo: BRAND_THEME.magenta,
      skyTop: BRAND_THEME.canvas,
      skyMid: "#170B14",
      ambientLeft: BRAND_THEME.magenta,
      ambientRight: BRAND_THEME.volt,
      laserA: BRAND_THEME.magenta,
      laserB: BRAND_THEME.volt,
      strobeColor: BRAND_THEME.ink,
      bpmLabel: "126 BPM",
      bpmPulse: 4,
    };
  }
  if (lower.includes("uzi")) {
    return {
      key: "lil_uzi_vert",
      primary: BRAND_THEME.coral,
      secondary: BRAND_THEME.volt,
      halo: BRAND_THEME.coral,
      skyTop: BRAND_THEME.canvas,
      skyMid: "#1A0D0A",
      ambientLeft: BRAND_THEME.coral,
      ambientRight: BRAND_THEME.volt,
      laserA: BRAND_THEME.coral,
      laserB: BRAND_THEME.volt,
      strobeColor: BRAND_THEME.ink,
      bpmLabel: "148 BPM",
      bpmPulse: 4,
    };
  }
  if (lower.includes("swae")) {
    return {
      key: "swae_lee",
      primary: BRAND_THEME.cyan,
      secondary: BRAND_THEME.coral,
      halo: BRAND_THEME.cyan,
      skyTop: BRAND_THEME.canvas,
      skyMid: "#0B161C",
      ambientLeft: BRAND_THEME.cyan,
      ambientRight: BRAND_THEME.coral,
      laserA: BRAND_THEME.cyan,
      laserB: BRAND_THEME.coral,
      strobeColor: BRAND_THEME.cyan,
      bpmLabel: "102 BPM",
      bpmPulse: 2,
    };
  }
  return {
    key: "headliner",
    primary: BRAND_THEME.volt,
    secondary: BRAND_THEME.coral,
    halo: BRAND_THEME.volt,
    skyTop: BRAND_THEME.canvas,
    skyMid: BRAND_THEME.charcoal,
    ambientLeft: BRAND_THEME.volt,
    ambientRight: BRAND_THEME.coral,
    laserA: BRAND_THEME.volt,
    laserB: BRAND_THEME.coral,
    strobeColor: BRAND_THEME.ink,
    bpmLabel: "124 BPM",
    bpmPulse: 2,
  };
}

/**
 * Renders the Liquid-Glass Stage LED Wall + Frosted Partner Pills via Satori
 * positioned cleanly at Y=364..696 (strictly below the Y=176 safe-zone badge, zero overlap).
 */
async function renderStageLedHeaderPng(params, outputPath) {
  const { artist, trackTitle, stageTag, sponsors, profile } = params;
  const fonts = loadBundledFonts();
  const sponsorList =
    sponsors && sponsors.length > 0
      ? sponsors.slice(0, 3)
      : DEFAULT_SPONSORS.slice(0, 3);

  const node = {
    type: "div",
    props: {
      style: {
        width: "1080px",
        height: "1920px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        backgroundColor: "transparent",
        fontFamily: "Space Grotesk",
      },
      children: [
        // Frosted Liquid-Glass Stage LED Screen Panel
        {
          type: "div",
          props: {
            style: {
              position: "absolute",
              left: "104px",
              top: "420px",
              width: "872px",
              height: "312px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "26px 34px 24px 34px",
              borderRadius: "28px",
              borderTop: "2px solid rgba(255, 255, 255, 0.34)",
              borderLeft: "1.5px solid rgba(255, 255, 255, 0.16)",
              borderRight: "1.5px solid rgba(255, 255, 255, 0.14)",
              borderBottom: "1.5px solid rgba(255, 255, 255, 0.10)",
              backgroundImage:
                "linear-gradient(158deg, rgba(255,255,255,0.11) 0%, rgba(13,18,29,0.72) 48%, rgba(7,9,14,0.84) 100%)",
            },
            children: [
              // Top JetBrains Mono Status Strip
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    width: "100%",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontFamily: "JetBrains Mono",
                    fontSize: "17px",
                    fontWeight: 700,
                    letterSpacing: "0.18em",
                  },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          color: profile.primary,
                        },
                        children: [
                          {
                            type: "div",
                            props: {
                              style: {
                                width: "10px",
                                height: "10px",
                                borderRadius: "999px",
                                backgroundColor: profile.primary,
                              },
                            },
                          },
                          {
                            type: "span",
                            props: {
                              children: `${(stageTag || "MAIN STAGE").toUpperCase()} // LIVE LED`,
                            },
                          },
                        ],
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          color: "#98A2B3",
                          backgroundColor: "rgba(255,255,255,0.06)",
                          border: "1px solid rgba(255,255,255,0.14)",
                          borderRadius: "999px",
                          padding: "5px 14px",
                          fontSize: "14px",
                        },
                        children: `${profile.bpmLabel || "122 BPM"} • 24FPS`,
                      },
                    },
                  ],
                },
              },

              // Editorial Artist & Track Lockup
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: "8px",
                  },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: {
                          color: "#F7F8FC",
                          fontSize: "62px",
                          fontWeight: 700,
                          letterSpacing: "-0.02em",
                          lineHeight: "0.98",
                        },
                        children: artist.toUpperCase(),
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: {
                          color: profile.primary,
                          fontSize: "24px",
                          fontWeight: 500,
                          letterSpacing: "0.18em",
                        },
                        children: trackTitle.toUpperCase(),
                      },
                    },
                  ],
                },
              },

              // Frosted Liquid-Glass Partner Pills (refined monochrome glass + subtle accent dot)
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    width: "804px",
                    gap: "12px",
                    justifyContent: "space-between",
                  },
                  children: sponsorList.map((sp, i) => {
                    const upperName = sp.name.toUpperCase();
                    const dotColor =
                      SPONSOR_DOT_COLORS[upperName] ||
                      (i % 2 === 0 ? profile.primary : profile.secondary);
                    return {
                      type: "div",
                      key: `led-sp-${i}`,
                      props: {
                        style: {
                          flex: 1,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "10px",
                          backgroundColor: "rgba(255, 255, 255, 0.06)",
                          borderTop: "1px solid rgba(255, 255, 255, 0.24)",
                          borderLeft: "1px solid rgba(255, 255, 255, 0.12)",
                          borderRight: "1px solid rgba(255, 255, 255, 0.12)",
                          borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
                          color: "#F7F8FC",
                          borderRadius: "999px",
                          padding: "11px 14px",
                          fontSize: "17px",
                          fontWeight: 700,
                          letterSpacing: "0.08em",
                        },
                        children: [
                          {
                            type: "div",
                            props: {
                              style: {
                                width: "9px",
                                height: "9px",
                                borderRadius: "999px",
                                backgroundColor: dotColor,
                              },
                            },
                          },
                          {
                            type: "span",
                            props: { children: upperName },
                          },
                        ],
                      },
                    };
                  }),
                },
              },
            ],
          },
        },
      ],
    },
  };

  const svg = await satori(node, { width: 1080, height: 1920, fonts });
  const resvg = new Resvg(svg, {
    font: { loadSystemFonts: false },
    fitTo: { mode: "width", value: 1080 },
  });
  fs.writeFileSync(outputPath, resvg.render().asPng());
  return outputPath;
}

/**
 * Generates custom artist stage performer SVG group (Layer 2) with sleek rim-lit silhouettes
 * harmonized to the Liquid Glass website accent palette.
 */
function buildArtistPerformerSvg(profile, phase, beat, beat2) {
  const cx = 540;
  const riserY = 1210;
  const key = profile.key;

  if (key === "the_motans") {
    const swayX = Math.sin(phase * Math.PI * 2) * 14;
    const bobY = Math.abs(Math.sin(phase * Math.PI * 2)) * 11;
    const armAngle = Math.sin(phase * Math.PI * 2) * 18;
    const ring1 = 115 + ((phase * 140) % 140);
    const ring2 = 115 + (((phase + 0.5) * 140) % 140);
    const ring1Op = (1 - (ring1 - 115) / 140) * 0.45;
    const ring2Op = (1 - (ring2 - 115) / 140) * 0.35;

    return `
      <!-- Acoustic Glass Wave Rings -->
      <circle cx="${cx + swayX * 0.4}" cy="925" r="${ring1.toFixed(1)}" fill="none" stroke="${profile.primary}" stroke-width="2.5" opacity="${ring1Op.toFixed(2)}" />
      <circle cx="${cx + swayX * 0.4}" cy="925" r="${ring2.toFixed(1)}" fill="none" stroke="${profile.secondary}" stroke-width="2.5" opacity="${ring2Op.toFixed(2)}" />

      <!-- Soft Ice / Amber Performer Rim Halo -->
      <ellipse cx="${cx}" cy="975" rx="${(190 + beat * 24).toFixed(1)}" ry="${(225 + beat * 20).toFixed(1)}" fill="url(#artistHalo)" opacity="${(0.45 + beat * 0.25).toFixed(2)}" />

      <g transform="translate(${swayX.toFixed(1)}, ${(-bobY).toFixed(1)})">
        <path d="M ${cx - 42} 1085 L ${cx - 50} ${riserY} L ${cx - 18} ${riserY} L ${cx - 12} 1090 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="2.6" />
        <path d="M ${cx + 42} 1085 L ${cx + 50} ${riserY} L ${cx + 18} ${riserY} L ${cx + 12} 1090 Z" fill="#07090E" stroke="${profile.secondary}" stroke-width="2.6" />
        <path d="M ${cx - 78} 945 Q ${cx - 88} 1020 ${cx - 62} 1105 L ${cx + 62} 1105 Q ${cx + 88} 1020 ${cx + 78} 945 Q ${cx + 42} 912 ${cx} 920 Q ${cx - 42} 912 ${cx - 78} 945 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="3.5" />
        <path d="M ${cx - 26} 924 L ${cx} 992 L ${cx + 26} 924" fill="none" stroke="rgba(247,248,252,0.55)" stroke-width="2.5" />
        <path d="M ${cx + 68} 956 Q ${cx + 128} ${915 - armAngle} ${cx + 158} ${845 - armAngle * 1.3}" fill="none" stroke="#07090E" stroke-width="24" stroke-linecap="round" />
        <path d="M ${cx + 68} 956 Q ${cx + 128} ${915 - armAngle} ${cx + 158} ${845 - armAngle * 1.3}" fill="none" stroke="${profile.primary}" stroke-width="3" stroke-linecap="round" />
        <path d="M ${cx - 68} 960 Q ${cx - 102} 992 ${cx - 42} 970" fill="none" stroke="#07090E" stroke-width="22" stroke-linecap="round" />
        <path d="M ${cx - 68} 960 Q ${cx - 102} 992 ${cx - 42} 970" fill="none" stroke="${profile.secondary}" stroke-width="2.8" stroke-linecap="round" />
        <circle cx="${cx}" cy="872" r="38" fill="#07090E" stroke="${profile.primary}" stroke-width="3.2" />
        <path d="M ${cx - 38} 864 Q ${cx - 34} 822 ${cx + 4} 826 Q ${cx + 44} 830 ${cx + 38} 866 Q ${cx + 12} 846 ${cx - 38} 864 Z" fill="#07090E" stroke="rgba(247,248,252,0.45)" stroke-width="2" />
      </g>

      <!-- Brushed Glass-Chrome Mic Stand -->
      <g transform="translate(${(swayX * 0.35).toFixed(1)}, 0)">
        <line x1="${cx - 48}" y1="905" x2="${cx - 60}" y2="${riserY}" stroke="#CBD5E1" stroke-width="5" />
        <ellipse cx="${cx - 60}" cy="${riserY}" rx="34" ry="8" fill="#111827" stroke="${profile.primary}" stroke-width="2.2" />
        <rect x="${cx - 60}" y="876" width="24" height="36" rx="12" fill="#F7F8FC" stroke="${profile.primary}" stroke-width="2.4" />
        <line x1="${cx - 56}" y1="888" x2="${cx - 40}" y2="888" stroke="#07090E" stroke-width="2" />
        <line x1="${cx - 56}" y1="898" x2="${cx - 40}" y2="898" stroke="#07090E" stroke-width="2" />
      </g>
    `;
  }

  if (key === "inna") {
    const bounceY = Math.abs(Math.sin(phase * Math.PI * 4)) * 26;
    const hipX = Math.sin(phase * Math.PI * 2) * 24;
    const hairWave1 = Math.sin(phase * Math.PI * 4) * 22;
    const hairWave2 = Math.cos(phase * Math.PI * 4) * 26;
    const hypeArmY = 824 - beat2 * 52;

    return `
      <ellipse cx="${cx + hipX * 0.5}" cy="${(970 - bounceY).toFixed(1)}" rx="${(205 + beat2 * 34).toFixed(1)}" ry="${(235 + beat2 * 24).toFixed(1)}" fill="url(#artistHalo)" opacity="${(0.45 + beat2 * 0.25).toFixed(2)}" />

      <g transform="translate(${hipX.toFixed(1)}, ${(-bounceY).toFixed(1)})">
        <path d="M ${cx - 24} 848 Q ${cx - 96} ${892 + hairWave1} ${cx - 122} ${975 + hairWave2} Q ${cx - 72} ${960 + hairWave1 * 0.6} ${cx - 26} 918 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="3" />
        <path d="M ${cx + 24} 848 Q ${cx + 98} ${888 - hairWave1} ${cx + 126} ${968 - hairWave2} Q ${cx + 76} ${952 - hairWave1 * 0.6} ${cx + 26} 918 Z" fill="#07090E" stroke="${profile.secondary}" stroke-width="3" />
        <path d="M ${cx - 22} 1072 L ${cx - 56} ${riserY} L ${cx - 32} ${riserY} L ${cx - 4} 1078 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="2.6" />
        <path d="M ${cx + 22} 1072 L ${cx + 62} ${riserY} L ${cx + 38} ${riserY} L ${cx + 4} 1078 Z" fill="#07090E" stroke="${profile.secondary}" stroke-width="2.6" />
        <path d="M ${cx - 48} 934 L ${cx + 48} 934 L ${cx + 32} 1010 L ${cx + 58} 1082 L ${cx - 58} 1082 L ${cx - 32} 1010 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="3.5" />
        <line x1="${cx - 34}" y1="1008" x2="${cx + 34}" y2="1008" stroke="${profile.secondary}" stroke-width="3" />
        <path d="M ${cx + 44} 946 Q ${cx + 114} 902 ${cx + 150} ${hypeArmY.toFixed(1)}" fill="none" stroke="#07090E" stroke-width="20" stroke-linecap="round" />
        <path d="M ${cx + 44} 946 Q ${cx + 114} 902 ${cx + 150} ${hypeArmY.toFixed(1)}" fill="none" stroke="${profile.secondary}" stroke-width="3" stroke-linecap="round" />
        <path d="M ${cx - 44} 948 Q ${cx - 88} 972 ${cx - 34} 908" fill="none" stroke="#07090E" stroke-width="20" stroke-linecap="round" />
        <path d="M ${cx - 44} 948 Q ${cx - 88} 972 ${cx - 34} 908" fill="none" stroke="${profile.primary}" stroke-width="2.8" stroke-linecap="round" />
        <line x1="${cx - 44}" y1="922" x2="${cx - 22}" y2="892" stroke="#F7F8FC" stroke-width="6" stroke-linecap="round" />
        <circle cx="${cx - 20}" cy="889" r="8" fill="${profile.secondary}" />
        <circle cx="${cx}" cy="868" r="35" fill="#07090E" stroke="${profile.secondary}" stroke-width="3.2" />
      </g>
    `;
  }

  if (key === "lil_uzi_vert") {
    const jumpArc = Math.pow(Math.abs(Math.sin(phase * Math.PI * 4)), 0.7) * 62;
    const leanX = Math.sin(phase * Math.PI * 2) * 20;
    const chainSwing = Math.sin(phase * Math.PI * 4) * 14;
    const armLift = beat2 * 42;

    return `
      <ellipse cx="${cx}" cy="${(940 - jumpArc).toFixed(1)}" rx="${(210 + beat2 * 44).toFixed(1)}" ry="${(240 + beat2 * 30).toFixed(1)}" fill="url(#artistHalo)" opacity="${(0.46 + beat2 * 0.28).toFixed(2)}" />

      <g transform="translate(${leanX.toFixed(1)}, ${(-jumpArc).toFixed(1)})">
        <path d="M ${cx - 34} 1072 Q ${cx - 82} 1126 ${cx - 56} 1196" fill="none" stroke="#07090E" stroke-width="30" stroke-linecap="round" />
        <path d="M ${cx - 34} 1072 Q ${cx - 82} 1126 ${cx - 56} 1196" fill="none" stroke="${profile.primary}" stroke-width="3.2" stroke-linecap="round" />
        <path d="M ${cx + 34} 1072 Q ${cx + 88} 1122 ${cx + 62} 1196" fill="none" stroke="#07090E" stroke-width="30" stroke-linecap="round" />
        <path d="M ${cx + 34} 1072 Q ${cx + 88} 1122 ${cx + 62} 1196" fill="none" stroke="#F7F8FC" stroke-width="3" stroke-linecap="round" />
        <path d="M ${cx - 72} 938 L ${cx + 72} 938 L ${cx + 58} 1084 L ${cx - 58} 1084 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="3.6" />
        <path d="M ${cx - 26} 944 Q ${cx + chainSwing} 1022 ${cx + 26} 944" fill="none" stroke="#F7F8FC" stroke-width="4" stroke-dasharray="6 4" />
        <polygon points="${cx + chainSwing},1006 ${cx + chainSwing - 11},1022 ${cx + chainSwing},1038 ${cx + chainSwing + 11},1022" fill="${profile.secondary}" stroke="#F7F8FC" stroke-width="2" />
        <path d="M ${cx - 66} 952 Q ${cx - 134} ${905 - armLift} ${cx - 156} ${826 - armLift}" fill="none" stroke="#07090E" stroke-width="24" stroke-linecap="round" />
        <path d="M ${cx - 66} 952 Q ${cx - 134} ${905 - armLift} ${cx - 156} ${826 - armLift}" fill="none" stroke="${profile.primary}" stroke-width="3.2" stroke-linecap="round" />
        <path d="M ${cx + 66} 952 Q ${cx + 136} ${905 - armLift} ${cx + 152} ${822 - armLift}" fill="none" stroke="#07090E" stroke-width="24" stroke-linecap="round" />
        <path d="M ${cx + 66} 952 Q ${cx + 136} ${905 - armLift} ${cx + 152} ${822 - armLift}" fill="none" stroke="#F7F8FC" stroke-width="3.2" stroke-linecap="round" />
        <circle cx="${cx + 154}" cy="${(812 - armLift).toFixed(1)}" r="10" fill="${profile.secondary}" stroke="#F7F8FC" stroke-width="2.5" />
        <polygon points="${cx - 42},855 ${cx - 64},808 ${cx - 28},828 ${cx - 34},774 ${cx - 6},816 ${cx + 12},766 ${cx + 26},818 ${cx + 60},786 ${cx + 42},838 ${cx + 68},832 ${cx + 40},862" fill="#07090E" stroke="${profile.primary}" stroke-width="3.2" />
        <circle cx="${cx}" cy="872" r="36" fill="#07090E" stroke="#F7F8FC" stroke-width="3" />
        <rect x="${cx - 28}" y="860" width="56" height="14" rx="7" fill="${profile.secondary}" stroke="#F7F8FC" stroke-width="2" />
      </g>
    `;
  }

  if (key === "swae_lee") {
    const swayX = Math.sin(phase * Math.PI * 2) * 18;
    const bobY = Math.abs(Math.sin(phase * Math.PI * 2)) * 15;
    const dreadSwing = Math.sin(phase * Math.PI * 4) * 15;
    const waveShift = Math.sin(phase * Math.PI * 2) * 30;

    return `
      <g opacity="0.38">
        <path d="M 110 1200 Q 145 1030 185 910" fill="none" stroke="${profile.primary}" stroke-width="8" stroke-linecap="round" />
        <path d="M 185 910 Q 110 880 75 935 M 185 910 Q 145 845 95 855 M 185 910 Q 240 850 285 885 M 185 910 Q 250 905 290 950" fill="none" stroke="${profile.secondary}" stroke-width="4.5" stroke-linecap="round" />
        <path d="M 970 1200 Q 935 1030 895 910" fill="none" stroke="${profile.primary}" stroke-width="8" stroke-linecap="round" />
        <path d="M 895 910 Q 970 880 1005 935 M 895 910 Q 935 845 985 855 M 895 910 Q 840 850 795 885 M 895 910 Q 830 905 790 950" fill="none" stroke="${profile.secondary}" stroke-width="4.5" stroke-linecap="round" />
        <path d="M 80 1160 Q ${260 + waveShift} 1122 440 1160 T 800 1160 T 1000 1160" fill="none" stroke="${profile.primary}" stroke-width="3" />
        <path d="M 80 1185 Q ${260 - waveShift} 1148 440 1185 T 800 1185 T 1000 1185" fill="none" stroke="${profile.secondary}" stroke-width="3" />
      </g>

      <ellipse cx="${cx}" cy="970" rx="${(190 + beat * 28).toFixed(1)}" ry="${(225 + beat * 22).toFixed(1)}" fill="url(#artistHalo)" opacity="${(0.45 + beat * 0.24).toFixed(2)}" />

      <g transform="translate(${swayX.toFixed(1)}, ${(-bobY).toFixed(1)})">
        ${[-32, -20, -8, 8, 20, 32]
          .map(
            (dx, idx) =>
              `<path d="M ${cx + dx} 855 Q ${cx + dx * 1.6 + dreadSwing * (idx % 2 === 0 ? 1 : -0.6)} 912 ${cx + dx * 2.1 + dreadSwing} 964" fill="none" stroke="${idx % 2 === 0 ? profile.primary : profile.secondary}" stroke-width="6" stroke-linecap="round" />`
          )
          .join("")}
        <path d="M ${cx - 32} 1082 L ${cx - 46} ${riserY} L ${cx - 18} ${riserY} L ${cx - 8} 1088 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="2.6" />
        <path d="M ${cx + 32} 1082 L ${cx + 46} ${riserY} L ${cx + 18} ${riserY} L ${cx + 8} 1088 Z" fill="#07090E" stroke="${profile.secondary}" stroke-width="2.6" />
        <path d="M ${cx - 64} 942 L ${cx + 64} 942 L ${cx + 50} 1088 L ${cx - 50} 1088 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="3.6" />
        <path d="M ${cx + 60} 956 Q ${cx + 148} 946 ${cx + 210} ${916 - beat * 22}" fill="none" stroke="#07090E" stroke-width="22" stroke-linecap="round" />
        <path d="M ${cx + 60} 956 Q ${cx + 148} 946 ${cx + 210} ${916 - beat * 22}" fill="none" stroke="${profile.primary}" stroke-width="3.2" stroke-linecap="round" />
        <path d="M ${cx - 60} 956 Q ${cx - 102} 970 ${cx - 36} 908" fill="none" stroke="#07090E" stroke-width="22" stroke-linecap="round" />
        <path d="M ${cx - 60} 956 Q ${cx - 102} 970 ${cx - 36} 908" fill="none" stroke="${profile.secondary}" stroke-width="3.2" stroke-linecap="round" />
        <circle cx="${cx - 24}" cy="894" r="9" fill="${profile.secondary}" />
        <circle cx="${cx}" cy="872" r="36" fill="#07090E" stroke="${profile.primary}" stroke-width="3.2" />
      </g>
    `;
  }

  // Default Headliner
  const bobY = Math.abs(Math.sin(phase * Math.PI * 4)) * 20;
  return `
    <ellipse cx="${cx}" cy="970" rx="${(195 + beat * 26).toFixed(1)}" ry="${(225 + beat * 22).toFixed(1)}" fill="url(#artistHalo)" opacity="0.46" />
    <g transform="translate(0, ${(-bobY).toFixed(1)})">
      <path d="M ${cx - 38} 1085 L ${cx - 48} ${riserY} L ${cx - 16} ${riserY} L ${cx - 10} 1090 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="2.6" />
      <path d="M ${cx + 38} 1085 L ${cx + 48} ${riserY} L ${cx + 16} ${riserY} L ${cx + 10} 1090 Z" fill="#07090E" stroke="${profile.secondary}" stroke-width="2.6" />
      <path d="M ${cx - 68} 942 L ${cx + 68} 942 L ${cx + 54} 1090 L ${cx - 54} 1090 Z" fill="#07090E" stroke="${profile.primary}" stroke-width="3.6" />
      <path d="M ${cx + 62} 954 Q ${cx + 128} 900 ${cx + 155} ${835 - beat * 36}" fill="none" stroke="#07090E" stroke-width="22" stroke-linecap="round" />
      <path d="M ${cx + 62} 954 Q ${cx + 128} 900 ${cx + 155} ${835 - beat * 36}" fill="none" stroke="${profile.secondary}" stroke-width="3.2" stroke-linecap="round" />
      <circle cx="${cx}" cy="872" r="36" fill="#07090E" stroke="${profile.secondary}" stroke-width="3.2" />
    </g>
  `;
}

/**
 * Layer 3: Two parallax rows of sleek rim-lit dancing crowd silhouettes
 * harmonized to the Liquid Glass obsidian + restrained ice/teal/amber/rose palette.
 */
function buildDancingCrowdSvg(profile, phase) {
  const parts = [];

  // Back Parallax Row (11 concertgoers)
  for (let i = 0; i < 11; i++) {
    const x = 44 + i * 99;
    const pOff = (phase + i * 0.13) % 1;
    const jump = Math.abs(Math.sin(pOff * Math.PI * 4)) * 26;
    const armWave = Math.sin(pOff * Math.PI * 2) * 24;
    const baseY = 1435 - jump;
    const rim = i % 2 === 0 ? profile.primary : profile.secondary;

    parts.push(`
      <g opacity="0.86">
        <path d="M ${x - 26} ${baseY + 52} Q ${x - 52} ${baseY - 12} ${x - 42 + armWave * 0.5} ${baseY - 64}" fill="none" stroke="#0A0E17" stroke-width="15" stroke-linecap="round" />
        <path d="M ${x + 26} ${baseY + 52} Q ${x + 54} ${baseY - 14} ${x + 44 + armWave * 0.5} ${baseY - 70}" fill="none" stroke="#0A0E17" stroke-width="15" stroke-linecap="round" />
        <path d="M ${x - 44} 1920 L ${x - 38} ${baseY + 54} Q ${x} ${baseY + 26} ${x + 38} ${baseY + 54} L ${x + 44} 1920 Z" fill="#090D16" stroke="${rim}" stroke-opacity="0.65" stroke-width="1.8" />
        <circle cx="${x}" cy="${baseY + 12}" r="26" fill="#090D16" stroke="${rim}" stroke-opacity="0.7" stroke-width="2" />
        ${
          i % 3 === 1
            ? `<rect x="${(x + 34 + armWave * 0.5).toFixed(1)}" y="${(baseY - 94).toFixed(1)}" width="16" height="28" rx="4" fill="#F7F8FC" fill-opacity="0.9" stroke="${profile.primary}" stroke-width="1.8" />`
            : i % 3 === 2
              ? `<line x1="${(x - 42 + armWave * 0.5).toFixed(1)}" y1="${(baseY - 62).toFixed(1)}" x2="${(x - 56 + armWave).toFixed(1)}" y2="${(baseY - 118).toFixed(1)}" stroke="${rim}" stroke-opacity="0.85" stroke-width="5.5" stroke-linecap="round" />`
              : ""
        }
      </g>
    `);
  }

  // Front Parallax Row (10 larger foreground concertgoers with crisp rim-light)
  for (let i = 0; i < 10; i++) {
    const x = 18 + i * 114;
    const pOff = (phase + 0.37 + i * 0.19) % 1;
    const jump = Math.abs(Math.sin(pOff * Math.PI * 4)) * 38;
    const sway = Math.sin(pOff * Math.PI * 2) * 26;
    const baseY = 1615 - jump;
    const rim = i % 2 === 0 ? profile.primary : profile.secondary;

    parts.push(`
      <g>
        <path d="M ${x - 36} ${baseY + 64} Q ${x - 74} ${baseY - 12} ${x - 56 + sway * 0.7} ${baseY - 94}" fill="none" stroke="#05070B" stroke-width="22" stroke-linecap="round" />
        <path d="M ${x - 36} ${baseY + 64} Q ${x - 74} ${baseY - 12} ${x - 56 + sway * 0.7} ${baseY - 94}" fill="none" stroke="${rim}" stroke-opacity="0.72" stroke-width="2.4" stroke-linecap="round" />
        <path d="M ${x + 36} ${baseY + 64} Q ${x + 76} ${baseY - 16} ${x + 58 + sway * 0.7} ${baseY - 102}" fill="none" stroke="#05070B" stroke-width="22" stroke-linecap="round" />
        <path d="M ${x + 36} ${baseY + 64} Q ${x + 76} ${baseY - 16} ${x + 58 + sway * 0.7} ${baseY - 102}" fill="none" stroke="${rim}" stroke-opacity="0.72" stroke-width="2.4" stroke-linecap="round" />

        <path d="M ${x - 62} 1920 L ${x - 52} ${baseY + 62} Q ${x} ${baseY + 30} ${x + 52} ${baseY + 62} L ${x + 62} 1920 Z" fill="#05070B" stroke="${rim}" stroke-opacity="0.75" stroke-width="2.4" />
        <circle cx="${x}" cy="${baseY + 12}" r="34" fill="#05070B" stroke="${rim}" stroke-opacity="0.8" stroke-width="2.6" />

        ${
          i % 2 === 0
            ? `
              <rect x="${(x + 44 + sway * 0.7).toFixed(1)}" y="${(baseY - 136).toFixed(1)}" width="22" height="38" rx="5" fill="#F7F8FC" fill-opacity="0.92" stroke="${profile.primary}" stroke-width="2.2" />
              <rect x="${(x + 48 + sway * 0.7).toFixed(1)}" y="${(baseY - 129).toFixed(1)}" width="14" height="20" rx="2.5" fill="${profile.primary}" opacity="0.45" />
            `
            : `
              <line x1="${(x - 56 + sway * 0.7).toFixed(1)}" y1="${(baseY - 92).toFixed(1)}" x2="${(x - 74 + sway * 1.1).toFixed(1)}" y2="${(baseY - 166).toFixed(1)}" stroke="${rim}" stroke-opacity="0.8" stroke-width="7.5" stroke-linecap="round" />
              <line x1="${(x - 56 + sway * 0.7).toFixed(1)}" y1="${(baseY - 92).toFixed(1)}" x2="${(x - 74 + sway * 1.1).toFixed(1)}" y2="${(baseY - 166).toFixed(1)}" stroke="#F7F8FC" stroke-width="2.2" stroke-linecap="round" />
            `
        }
      </g>
    `);
  }

  return parts.join("\n");
}

/**
 * Generates one complete 1080x1920 Liquid-Glass animated concert frame SVG (Layers 1, 2, 3).
 */
function buildConcertFrameSvg(profile, f, totalFrames) {
  const phase = f / totalFrames;
  const beat = Math.pow(Math.abs(Math.sin(phase * Math.PI * 2)), 1.6);
  const beat2 = Math.pow(Math.abs(Math.sin(phase * Math.PI * 4)), 2.2);
  const strobeAlpha = beat2 > 0.9 ? ((beat2 - 0.9) / 0.1) * 0.11 : 0;

  // 6 Restrained Volumetric Stage Spotlights with soft gradient falloff
  const laserOriginXs = [130, 294, 458, 622, 786, 950];
  const laserCones = laserOriginXs
    .map((ox, i) => {
      const sweep =
        Math.sin((phase + i * 0.16) * Math.PI * 2) * (i % 2 === 0 ? 390 : -390);
      const tx = ox + sweep;
      const spread = 135 + beat * 55;
      const gradId = i % 2 === 0 ? "beamGradA" : "beamGradB";
      const op = (0.16 + beat2 * 0.16).toFixed(2);
      return `<polygon points="${ox},86 ${(tx - spread).toFixed(1)},1650 ${(tx + spread).toFixed(1)},1650" fill="url(#${gradId})" opacity="${op}" />`;
    })
    .join("\n");

  // 24-Band Frosted Liquid-Glass Audio Spectrum Equalizer Bars Behind Performer
  const eqBars = Array.from({ length: 24 })
    .map((_, i) => {
      const norm = Math.abs(i - 11.5) / 11.5;
      const wave =
        0.32 +
        0.68 *
          Math.abs(
            Math.sin((phase * 2 + i * 0.14) * Math.PI * 2) *
              Math.cos((phase + i * 0.09) * Math.PI * 2)
          );
      const h = Math.round((74 + (1 - norm * 0.52) * 265) * wave);
      const bx = 132 + i * 34;
      const by = 1192 - h;
      const accent = i % 3 === 0 ? profile.secondary : profile.primary;
      const fillGrad = i % 3 === 0 ? "eqFillB" : "eqFillA";
      return `
        <rect x="${bx}" y="${by}" width="22" height="${h}" rx="6" fill="url(#${fillGrad})" stroke="rgba(255,255,255,0.22)" stroke-width="1.2" />
        <rect x="${bx + 2}" y="${by + 2}" width="18" height="10" rx="3" fill="${accent}" opacity="0.98" />
      `;
    })
    .join("\n");

  // 20 Subtle Floating Atmospheric Light Motes
  const embers = Array.from({ length: 20 })
    .map((_, i) => {
      const baseX = 76 + ((i * 149) % 928);
      const wobbleX = Math.sin((phase + i * 0.21) * Math.PI * 2) * 28;
      const yProgress = (phase + ((i * 0.081) % 1)) % 1;
      const y = 1320 - yProgress * 1020;
      const r = 2.6 + (i % 3) * 1.4;
      const op = Math.sin(yProgress * Math.PI) * 0.72;
      const col =
        i % 3 === 0 ? "#F7F8FC" : i % 2 === 0 ? profile.primary : profile.secondary;
      return `<circle cx="${(baseX + wobbleX).toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${col}" opacity="${op.toFixed(2)}" />`;
    })
    .join("\n");

  // Restrained Atmospheric Stage Wing Uplights
  const plumeH = 180 + beat2 * 180;
  const plumeOp = (0.24 + beat2 * 0.28).toFixed(2);

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <defs>
    <linearGradient id="arenaBg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${profile.skyTop}" />
      <stop offset="46%" stop-color="${profile.skyMid}" />
      <stop offset="82%" stop-color="#080B12" />
      <stop offset="100%" stop-color="#05070B" />
    </linearGradient>
    <radialGradient id="ambientPoolLeft" cx="16%" cy="14%" r="55%">
      <stop offset="0%" stop-color="${profile.ambientLeft}" stop-opacity="0.24" />
      <stop offset="60%" stop-color="${profile.ambientLeft}" stop-opacity="0.06" />
      <stop offset="100%" stop-color="${profile.ambientLeft}" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="ambientPoolRight" cx="84%" cy="18%" r="50%">
      <stop offset="0%" stop-color="${profile.ambientRight}" stop-opacity="0.18" />
      <stop offset="60%" stop-color="${profile.ambientRight}" stop-opacity="0.04" />
      <stop offset="100%" stop-color="${profile.ambientRight}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="beamGradA" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${profile.laserA}" stop-opacity="0.92" />
      <stop offset="55%" stop-color="${profile.laserA}" stop-opacity="0.30" />
      <stop offset="100%" stop-color="${profile.laserA}" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="beamGradB" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${profile.laserB}" stop-opacity="0.88" />
      <stop offset="55%" stop-color="${profile.laserB}" stop-opacity="0.26" />
      <stop offset="100%" stop-color="${profile.laserB}" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="eqFillA" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${profile.primary}" stop-opacity="0.38" />
      <stop offset="100%" stop-color="#101118" stop-opacity="0.72" />
    </linearGradient>
    <linearGradient id="eqFillB" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${profile.secondary}" stop-opacity="0.36" />
      <stop offset="100%" stop-color="#101118" stop-opacity="0.72" />
    </linearGradient>
    <radialGradient id="artistHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${profile.halo}" stop-opacity="0.72" />
      <stop offset="55%" stop-color="${profile.primary}" stop-opacity="0.22" />
      <stop offset="100%" stop-color="${profile.primary}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="uplightGrad" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0%" stop-color="${profile.secondary}" stop-opacity="0.85" />
      <stop offset="50%" stop-color="${profile.primary}" stop-opacity="0.45" />
      <stop offset="100%" stop-color="#F7F8FC" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="riserGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#151D2B" />
      <stop offset="100%" stop-color="#07090E" />
    </linearGradient>
  </defs>

  <!-- Deep Obsidian Slate Backdrop + Website Ambient Light Pools -->
  <rect x="0" y="0" width="1080" height="1920" fill="url(#arenaBg)" />
  <rect x="0" y="0" width="1080" height="1920" fill="url(#ambientPoolLeft)" />
  <rect x="0" y="0" width="1080" height="1920" fill="url(#ambientPoolRight)" />

  <!-- Architectural Frosted Stage Truss Rig -->
  <rect x="44" y="48" width="992" height="38" rx="10" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.16)" stroke-width="1.8" />
  <line x1="52" y1="50" x2="1028" y2="50" stroke="rgba(255,255,255,0.28)" stroke-width="1.5" />
  ${laserOriginXs
    .map(
      (ox, i) =>
        `<circle cx="${ox}" cy="86" r="${(8.5 + beat2 * 3).toFixed(1)}" fill="${i % 2 === 0 ? profile.laserA : profile.laserB}" stroke="rgba(247,248,252,0.75)" stroke-width="1.8" />`
    )
    .join("")}

  <!-- Layer 1: Sweeping Volumetric Spotlights -->
  ${laserCones}

  <!-- Twin Atmospheric Stage-Wing Uplights -->
  <path d="M 92 1240 Q 130 ${(1240 - plumeH).toFixed(1)} 168 1240 Z" fill="url(#uplightGrad)" opacity="${plumeOp}" />
  <path d="M 912 1240 Q 950 ${(1240 - plumeH).toFixed(1)} 988 1240 Z" fill="url(#uplightGrad)" opacity="${plumeOp}" />

  <!-- Frosted Glass Audio Spectrum Bars Behind Stage -->
  ${eqBars}

  <!-- Subtle Floating Atmospheric Light Motes -->
  ${embers}

  <!-- Elevated Liquid-Glass Stage Riser & Specular Deck Rim -->
  <polygon points="150,1210 930,1210 1010,1286 70,1286" fill="url(#riserGrad)" stroke="rgba(255,255,255,0.22)" stroke-width="2.2" />
  <line x1="150" y1="1210" x2="930" y2="1210" stroke="${profile.primary}" stroke-width="4" opacity="${(0.65 + beat * 0.35).toFixed(2)}" />
  <line x1="164" y1="1213" x2="916" y2="1213" stroke="rgba(255,255,255,0.45)" stroke-width="1.5" />

  <!-- Layer 2: Custom Animated Rim-Lit Performer -->
  ${buildArtistPerformerSvg(profile, phase, beat, beat2)}

  <!-- Layer 3: Two Parallax Rows of Sleek Rim-Lit Dancing Crowd -->
  ${buildDancingCrowdSvg(profile, phase)}

  <!-- Subtle Beat-Synced Atmospheric Shimmer -->
  ${
    strobeAlpha > 0.01
      ? `<rect x="0" y="0" width="1080" height="1920" fill="${profile.strobeColor}" opacity="${strobeAlpha.toFixed(3)}" />`
      : ""
  }
</svg>`.trim();
}

function hardenFfmpegArgs(args) {
  const forbiddenProtoRe =
    /^(?:https?|ftps?|tcp|udp|tls|rtsp|rtmps?|mms[ht]?|hls\+|concat|subfile|crypto|data|gopher|sftp|smb|file|pipe)(?:,[^:]*)?:/i;
  const hasUnsafeProto = (val) => {
    if (forbiddenProtoRe.test(val)) return true;
    const firstSep = val.search(/[\\/]/);
    const colonIdx = val.indexOf(":");
    if (colonIdx !== -1 && (firstSep === -1 || colonIdx < firstSep)) {
      return !(colonIdx === 1 && /^[a-zA-Z]:[\\/]/.test(val));
    }
    return false;
  };
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    if (arg.includes("\0")) {
      throw new Error("FFmpeg argument contains NUL byte.");
    }
    if (arg === "-i") {
      const next = String(args[i + 1] ?? "");
      const isLavfi = i >= 2 && args[i - 2] === "-f" && args[i - 1] === "lavfi";
      if (!isLavfi) {
        if (!next || next.startsWith("-") || hasUnsafeProto(next)) {
          throw new Error("Unsafe FFmpeg input rejected.");
        }
        out.push("-protocol_whitelist", "file,pipe");
      }
    }
    out.push(arg);
  }
  return out;
}

function runFfmpegSpawn(ffmpegBin, args, timeoutMs = 90_000) {
  const safeArgs = hardenFfmpegArgs(args);
  const MAX_STDERR_CHARS = 128 * 1024;
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, safeArgs, { windowsHide: true, shell: false });
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`FFmpeg motion render timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    proc.stderr.on("data", (d) => {
      stderr += d.toString("utf-8");
      if (stderr.length > MAX_STDERR_CHARS) {
        stderr = stderr.slice(-MAX_STDERR_CHARS);
      }
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else
        reject(
          new Error(`FFmpeg motion render exited ${code}: ${stderr.slice(-600)}`)
        );
    });
  });
}

const inFlightFrameDirs = new Map();

function ensureConcertFrames(frameCacheDir, profile, renderWidth, totalFrames) {
  const firstFrameFile = path.join(frameCacheDir, "frame_000.png");
  const lastFrameFile = path.join(
    frameCacheDir,
    `frame_${String(totalFrames - 1).padStart(3, "0")}.png`
  );
  const hasCachedFrames =
    fs.existsSync(firstFrameFile) &&
    fs.statSync(firstFrameFile).size > 2048 &&
    fs.existsSync(lastFrameFile) &&
    fs.statSync(lastFrameFile).size > 2048;

  if (hasCachedFrames) {
    return Promise.resolve();
  }

  const existing = inFlightFrameDirs.get(frameCacheDir);
  if (existing) return existing;

  const job = Promise.resolve().then(() => {
    try {
      for (let f = 0; f < totalFrames; f++) {
        const frameFile = path.join(
          frameCacheDir,
          `frame_${String(f).padStart(3, "0")}.png`
        );
        const svg = buildConcertFrameSvg(profile, f, totalFrames);
        const resvg = new Resvg(svg, {
          font: { loadSystemFonts: false },
          fitTo: { mode: "width", value: renderWidth },
        });
        const tmpFrame = `${frameFile}.${process.pid}.${crypto.randomBytes(2).toString("hex")}.tmp`;
        fs.writeFileSync(tmpFrame, resvg.render().asPng());
        try {
          fs.renameSync(tmpFrame, frameFile);
        } catch {
          fs.copyFileSync(tmpFrame, frameFile);
          fs.rmSync(tmpFrame, { force: true });
        }
      }
    } finally {
      inFlightFrameDirs.delete(frameCacheDir);
    }
  });

  inFlightFrameDirs.set(frameCacheDir, job);
  return job;
}

/**
 * Generates a 24fps beat-reactive Liquid-Glass concert motion-graphic MP4 (1080x1920)
 * harmonized with EncoreCut's obsidian/ice-cyan/teal/amber/rose design system.
 */
export async function renderAnimatedConcertSceneMp4(params) {
  const {
    ffmpegBin,
    artist,
    trackTitle,
    stageTag = "MAIN STAGE",
    sponsors = DEFAULT_SPONSORS,
    durationSec = 14,
    outputPath,
    width = 1080,
    height = 1920,
    fps = 24,
    loopSeconds = 2,
    audioFilterArgs = null,
    audioExtraInputs = [],
    audioMap = null,
  } = params;

  const totalFrames = Math.max(24, Math.round(fps * loopSeconds));
  const profile = resolveArtistProfile(artist);
  const tempDir = fs.mkdtempSync(
    path.join(
      os.tmpdir(),
      `encorecut-motion-${crypto.randomBytes(3).toString("hex")}-`
    )
  );

  try {
    const sponsorPool =
      sponsors && sponsors.length > 0 ? sponsors : DEFAULT_SPONSORS;
    const rotatedSponsors = [
      ...sponsorPool.slice(1),
      ...sponsorPool.slice(0, 1),
    ];

    const ledPngA = path.join(tempDir, "led_a.png");
    const ledPngB = path.join(tempDir, "led_b.png");
    await renderStageLedHeaderPng(
      { artist, trackTitle, stageTag, sponsors: sponsorPool, profile },
      ledPngA
    );
    await renderStageLedHeaderPng(
      { artist, trackTitle, stageTag, sponsors: rotatedSponsors, profile },
      ledPngB
    );

    const renderWidth = width >= 1080 ? 720 : width;
    const artistSlug = profile.key.replace(/[^a-z0-9_-]/gi, "_");
    const frameCacheDir = path.join(
      SCENE_CACHE_DIR,
      `${artistSlug}-${THEME_HASH}-${renderWidth}w-${totalFrames}f`
    );
    fs.mkdirSync(frameCacheDir, { recursive: true });
    await ensureConcertFrames(frameCacheDir, profile, renderWidth, totalFrames);

    const framePattern = path.join(frameCacheDir, "frame_%03d.png");
    // Dynamic camera punch-ins on the beat + handheld concert sway via zoompan (d=1 per input frame)
    const args = [
      "-y",
      "-framerate",
      String(fps),
      "-stream_loop",
      "-1",
      "-i",
      framePattern,
      "-i",
      ledPngA,
      "-i",
      ledPngB,
      ...audioExtraInputs,
    ];

    const filterParts = [
      `[0:v]scale=${width}:${height},setsar=1[vloop]`,
      `[1:v]scale=${width}:${height}[leda]`,
      `[2:v]scale=${width}:${height}[ledb]`,
      `[vloop][leda]overlay=0:0:enable='lt(mod(t,7.0),3.5)'[vled1]`,
      `[vled1][ledb]overlay=0:0:enable='gte(mod(t,7.0),3.5)'[vled2]`,
      `[vled2]zoompan=z='1.015+0.045*pow(abs(sin(in_time*3.14159)),2)':x='iw/2-(iw/zoom/2)+14*sin(in_time*1.3)':y='ih/2-(ih/zoom/2)+12*cos(in_time*0.95)':d=1:s=${width}x${height}:fps=${fps},setsar=1[vout]`,
    ];

    if (audioFilterArgs) {
      filterParts.push(audioFilterArgs);
    }

    args.push(
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "[vout]"
    );

    if (audioMap) {
      args.push("-map", audioMap, "-c:a", "aac", "-b:a", "128k");
    } else {
      args.push("-an");
    }

    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-threads",
      "0",
      "-crf",
      "22",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-t",
      String(durationSec),
      outputPath
    );

    await runFfmpegSpawn(ffmpegBin, args, 120_000);
    return outputPath;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
