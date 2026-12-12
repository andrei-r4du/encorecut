import fs from "node:fs";
import path from "node:path";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import { BRAND_THEME } from "@/lib/brand-theme";
import type { KineticCaption } from "@/lib/schema";

interface LoadedFont {
  name: string;
  data: Buffer;
  weight: 500 | 700;
  style: "normal";
}

let cachedFonts: LoadedFont[] | null = null;

function readFontFile(pkg: string, filename: string): Buffer {
  const fullPath = path.join(
    process.cwd(),
    "node_modules",
    pkg,
    "files",
    filename
  );
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Required bundled font file missing: ${fullPath}`);
  }
  return fs.readFileSync(fullPath);
}

export function loadOverlayFonts(): LoadedFont[] {
  if (cachedFonts) return cachedFonts;

  const fonts: LoadedFont[] = [
    {
      name: "Space Grotesk",
      data: readFontFile(
        "@fontsource/space-grotesk",
        "space-grotesk-latin-500-normal.woff"
      ),
      weight: 500,
      style: "normal",
    },
    {
      name: "Space Grotesk",
      data: readFontFile(
        "@fontsource/space-grotesk",
        "space-grotesk-latin-700-normal.woff"
      ),
      weight: 700,
      style: "normal",
    },
  ];

  // Load Latin-Extended subset fallback for Romanian diacritics (Ă, Â, Î, Ș, Ț)
  try {
    fonts.push(
      {
        name: "Space Grotesk Ext",
        data: readFontFile(
          "@fontsource/space-grotesk",
          "space-grotesk-latin-ext-500-normal.woff"
        ),
        weight: 500,
        style: "normal",
      },
      {
        name: "Space Grotesk Ext",
        data: readFontFile(
          "@fontsource/space-grotesk",
          "space-grotesk-latin-ext-700-normal.woff"
        ),
        weight: 700,
        style: "normal",
      }
    );
  } catch {
    // Latin subset remains available
  }

  // Include JetBrains Mono for technical timecodes/sync badges
  try {
    fonts.push({
      name: "JetBrains Mono",
      data: readFontFile(
        "@fontsource/jetbrains-mono",
        "jetbrains-mono-latin-700-normal.woff"
      ),
      weight: 700,
      style: "normal",
    });
  } catch {
    // Space Grotesk alone is sufficient
  }

  cachedFonts = fonts;
  return fonts;
}

async function renderSatoriPng(
  element: Parameters<typeof satori>[0],
  outputPath: string
): Promise<string> {
  const fonts = loadOverlayFonts();
  const svg = await satori(element, {
    width: 1080,
    height: 1920,
    fonts,
  });

  const resvg = new Resvg(svg, {
    font: {
      loadSystemFonts: false,
    },
    fitTo: {
      mode: "width",
      value: 1080,
    },
  });

  const pngData = resvg.render();
  const pngBuffer = pngData.asPng();
  fs.writeFileSync(outputPath, pngBuffer);
  return outputPath;
}

/**
 * Persistent top-left Liquid-Glass safe-zone badge anchored strictly inside X: 70..940, Y: 160..1520.
 * Placed at X: 80, Y: 176 with crisp specular top highlight matching src/app/globals.css.
 */
export async function renderStageBadgePng(params: {
  artist: string;
  trackTitle: string;
  stageTag: string;
  outputPath: string;
  headerOverride?: string;
  badgePillText?: string;
}): Promise<string> {
  const {
    artist,
    trackTitle,
    stageTag,
    outputPath,
    headerOverride,
    badgePillText = "STUDIO SYNCED",
  } = params;

  const node = {
    type: "div",
    props: {
      style: {
        width: "1080px",
        height: "1920px",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "transparent",
        fontFamily: "Space Grotesk, Space Grotesk Ext",
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              position: "absolute",
              left: "80px",
              top: "176px",
              maxWidth: "856px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            },
            children: [
              ...(headerOverride
                ? [
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          alignItems: "center",
                          alignSelf: "flex-start",
                          backgroundImage: `linear-gradient(180deg, #E5FF3B 0%, ${BRAND_THEME.volt} 100%)`,
                          color: BRAND_THEME.canvas,
                          padding: "7px 20px",
                          borderRadius: "999px",
                          fontSize: "20px",
                          fontWeight: 700,
                          letterSpacing: "0.1em",
                        },
                        children: headerOverride,
                      },
                    },
                  ]
                : []),
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    alignItems: "center",
                    gap: "16px",
                    backgroundImage:
                      "linear-gradient(155deg, rgba(255,255,255,0.14) 0%, rgba(14,19,30,0.78) 46%, rgba(7,9,14,0.88) 100%)",
                    borderTop: "2px solid rgba(255, 255, 255, 0.36)",
                    borderLeft: "1.5px solid rgba(255, 255, 255, 0.18)",
                    borderRight: "1.5px solid rgba(255, 255, 255, 0.14)",
                    borderBottom: "1.5px solid rgba(255, 255, 255, 0.10)",
                    borderRadius: "22px",
                    padding: "14px 24px",
                  },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: {
                          width: "13px",
                          height: "13px",
                          borderRadius: "999px",
                          backgroundColor: BRAND_THEME.volt,
                        },
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          flexDirection: "column",
                          gap: "4px",
                        },
                        children: [
                          {
                            type: "div",
                            props: {
                              style: {
                                display: "flex",
                                alignItems: "center",
                                gap: "10px",
                                color: "#F7F8FC",
                                fontSize: "26px",
                                fontWeight: 700,
                                letterSpacing: "-0.01em",
                              },
                              children: `${artist.toUpperCase()} • ${trackTitle.toUpperCase()}`,
                            },
                          },
                          {
                            type: "div",
                            props: {
                              style: {
                                display: "flex",
                                alignItems: "center",
                                gap: "12px",
                                color: "#98A2B3",
                                fontSize: "17px",
                                fontWeight: 700,
                                fontFamily: "JetBrains Mono",
                                letterSpacing: "0.08em",
                              },
                              children: [
                                {
                                  type: "span",
                                  props: {
                                    children: `${stageTag.toUpperCase()} • ENCORECUT`,
                                  },
                                },
                                {
                                  type: "span",
                                  props: {
                                    style: {
                                      backgroundColor:
                                        "rgba(217, 255, 0, 0.16)",
                                      border: `1px solid ${BRAND_THEME.volt}`,
                                      color: BRAND_THEME.volt,
                                      padding: "3px 12px",
                                      borderRadius: "999px",
                                      fontSize: "14px",
                                      fontWeight: 700,
                                    },
                                    children: badgePillText,
                                  },
                                },
                              ],
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  };

  return renderSatoriPng(node as never, outputPath);
}

/**
 * Timed Liquid-Glass kinetic lyric card anchored strictly at Y: 1355px..1490px inside Safe Box (X: 70..940).
 */
export async function renderKineticCaptionPng(params: {
  caption: KineticCaption;
  accentColor:
    | typeof BRAND_THEME.volt
    | typeof BRAND_THEME.coral
    | typeof BRAND_THEME.cyan
    | typeof BRAND_THEME.magenta
    | "#7DD3FC"
    | "#FBBF24"
    | "#2DD4BF"
    | "#FF5500"
    | "#D4FF00";
  outputPath: string;
}): Promise<string> {
  const { caption, outputPath } = params;
  // Normalize accents into the shared high-energy brand palette
  const accentColor =
    params.accentColor === "#FF5500" || params.accentColor === "#FBBF24"
      ? BRAND_THEME.coral
      : params.accentColor === "#D4FF00" || params.accentColor === "#7DD3FC"
        ? BRAND_THEME.volt
        : params.accentColor;

  const words = caption.text.trim().toUpperCase().split(/\s+/);
  const highlightTarget = caption.highlight_word.trim().toUpperCase();

  const wordNodes = words.map((word, i) => {
    const cleanWord = word.replace(/[^\p{L}\p{N}]/gu, "");
    const cleanHighlight = highlightTarget.replace(/[^\p{L}\p{N}]/gu, "");
    const isHighlight =
      Boolean(cleanHighlight) &&
      (cleanWord === cleanHighlight || word === highlightTarget);
    return {
      type: "span",
      key: `w-${i}`,
      props: {
        style: {
          color: isHighlight ? accentColor : "#F7F8FC",
          fontSize: "38px",
          fontWeight: 700,
          letterSpacing: "-0.01em",
          marginRight: "14px",
          lineHeight: "1.18",
        },
        children: word,
      },
    };
  });

  const node = {
    type: "div",
    props: {
      style: {
        width: "1080px",
        height: "1920px",
        display: "flex",
        backgroundColor: "transparent",
        fontFamily: "Space Grotesk, Space Grotesk Ext",
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              position: "absolute",
              left: "76px",
              top: "1355px",
              width: "856px",
              maxHeight: "135px",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-start",
              gap: "18px",
              backgroundImage:
                "linear-gradient(155deg, rgba(255,255,255,0.13) 0%, rgba(13,18,29,0.80) 48%, rgba(7,9,14,0.90) 100%)",
              borderTop: "2px solid rgba(255, 255, 255, 0.34)",
              borderLeft: "1.5px solid rgba(255, 255, 255, 0.16)",
              borderRight: "1.5px solid rgba(255, 255, 255, 0.14)",
              borderBottom: "1.5px solid rgba(255, 255, 255, 0.10)",
              borderRadius: "24px",
              padding: "18px 28px",
            },
            children: [
              {
                type: "div",
                props: {
                  style: {
                    width: "6px",
                    height: "52px",
                    borderRadius: "999px",
                    backgroundColor: accentColor,
                  },
                },
              },
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    width: "770px",
                  },
                  children: wordNodes,
                },
              },
            ],
          },
        },
      ],
    },
  };

  return renderSatoriPng(node as never, outputPath);
}
