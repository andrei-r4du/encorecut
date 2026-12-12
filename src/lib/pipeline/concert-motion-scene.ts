import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveFfmpegBinaries } from "@/lib/ffmpeg/binaries";
import {
  renderAnimatedConcertSceneMp4,
  resolveArtistProfile,
} from "./concert-motion-core.mjs";

export interface AnimatedConcertSceneParams {
  artist: string;
  trackTitle: string;
  stageTag?: string;
  sponsors?: Array<{ name: string; bg: string; fg: string }>;
  durationSec?: number;
  outputPath?: string;
}

export { resolveArtistProfile };

const SCENE_CACHE_DIR = path.join(
  process.cwd(),
  "data",
  "runtime",
  "scene-cache"
);

const THEME_HASH = crypto
  .createHash("sha1")
  .update(
    fs.readFileSync(
      path.join(process.cwd(), "src", "lib", "brand-theme.json"),
      "utf-8"
    )
  )
  .digest("hex")
  .slice(0, 10);

const inFlightSceneRenders = new Map<string, Promise<string>>();

/**
 * Generates (or reuses cached) 24fps beat-reactive animated dancing-crowd + custom artist
 * motion-graphic 1080x1920 concert video when no user upload, custom MP4, or stock MP4 exists.
 */
export async function generateAnimatedConcertScene(
  params: AnimatedConcertSceneParams
): Promise<string> {
  const { ffmpeg } = resolveFfmpegBinaries();
  const durationSec = Math.max(8, Math.min(25, params.durationSec ?? 14));

  if (params.outputPath) {
    fs.mkdirSync(path.dirname(params.outputPath), { recursive: true });
    await renderAnimatedConcertSceneMp4({
      ffmpegBin: ffmpeg,
      artist: params.artist,
      trackTitle: params.trackTitle,
      stageTag: params.stageTag ?? "MAIN STAGE",
      sponsors: params.sponsors,
      durationSec,
      outputPath: params.outputPath,
      width: 1080,
      height: 1920,
      fps: 24,
      loopSeconds: 2,
    });
    return params.outputPath;
  }

  fs.mkdirSync(SCENE_CACHE_DIR, { recursive: true });
  const profile = resolveArtistProfile(params.artist);
  const artistSlug = profile.key.replace(/[^a-z0-9_-]/gi, "_");
  const trackHash = crypto
    .createHash("sha1")
    .update(
      `${THEME_HASH}|${params.artist}|${params.trackTitle}|${params.stageTag ?? ""}|${Math.round(durationSec)}`
    )
    .digest("hex")
    .slice(0, 10);

  const cachedPath = path.join(
    SCENE_CACHE_DIR,
    `${artistSlug}-${THEME_HASH}-${trackHash}.mp4`
  );
  if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 100_000) {
    return cachedPath;
  }

  const existingRender = inFlightSceneRenders.get(cachedPath);
  if (existingRender) {
    return existingRender;
  }

  const renderPromise = (async () => {
    const tmpOutputPath = path.join(
      SCENE_CACHE_DIR,
      `${artistSlug}-${THEME_HASH}-${trackHash}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp.mp4`
    );
    try {
      await renderAnimatedConcertSceneMp4({
        ffmpegBin: ffmpeg,
        artist: params.artist,
        trackTitle: params.trackTitle,
        stageTag: params.stageTag ?? "MAIN STAGE",
        sponsors: params.sponsors,
        durationSec,
        outputPath: tmpOutputPath,
        width: 1080,
        height: 1920,
        fps: 24,
        loopSeconds: 2,
      });

      try {
        fs.renameSync(tmpOutputPath, cachedPath);
      } catch {
        if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 100_000) {
          fs.rmSync(tmpOutputPath, { force: true });
        } else {
          fs.copyFileSync(tmpOutputPath, cachedPath);
          fs.rmSync(tmpOutputPath, { force: true });
        }
      }

      return cachedPath;
    } finally {
      fs.rmSync(tmpOutputPath, { force: true });
      inFlightSceneRenders.delete(cachedPath);
    }
  })();

  inFlightSceneRenders.set(cachedPath, renderPromise);
  return renderPromise;
}
