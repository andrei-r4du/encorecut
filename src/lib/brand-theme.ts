import tokens from "./brand-theme.json";

/**
 * Shared EncoreCut Brand Design Tokens — Single source of truth for
 * Next.js UI components, Tailwind/CSS surfaces, Satori safe-zone overlays,
 * and the 24fps FFmpeg concert motion-graphics renderer.
 */
export const BRAND_THEME = {
  canvas: tokens.canvas,
  charcoal: tokens.charcoal,
  ink: tokens.ink,
  inkMuted: tokens.inkMuted,
  inkDim: tokens.inkDim,
  volt: tokens.volt,
  coral: tokens.coral,
  cyan: tokens.cyan,
  magenta: tokens.magenta,
  glassBorder: tokens.glassBorder,
  glassSpecular: tokens.glassSpecular,
  glassSurface: tokens.glassSurface,
} as const;

export type BrandAccentHex =
  | typeof BRAND_THEME.volt
  | typeof BRAND_THEME.coral
  | typeof BRAND_THEME.cyan
  | typeof BRAND_THEME.magenta;
