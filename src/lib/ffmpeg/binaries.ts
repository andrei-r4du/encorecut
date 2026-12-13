import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

interface ResolvedBinaries {
  ffmpeg: string;
  ffprobe: string;
  source: {
    ffmpeg: "system" | "static";
    ffprobe: "system" | "static";
  };
}

let cachedBinaries: ResolvedBinaries | null = null;

function isExecutable(binPath: string): boolean {
  try {
    const res = spawnSync(binPath, ["-version"], {
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true,
      shell: false,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

function resolvePackageBinary(
  pkgName: "ffmpeg-static" | "ffprobe-static"
): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod =
      pkgName === "ffmpeg-static"
        ? require("ffmpeg-static")
        : require("ffprobe-static");
    const candidate =
      typeof mod === "string"
        ? mod
        : typeof mod?.default === "string"
          ? mod.default
          : typeof mod?.path === "string"
            ? mod.path
            : null;
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  } catch {
    // Fallback to direct node_modules lookup if bundler remapped paths
  }

  const ext = process.platform === "win32" ? ".exe" : "";
  if (pkgName === "ffmpeg-static") {
    const direct = path.join(
      process.cwd(),
      "node_modules",
      "ffmpeg-static",
      `ffmpeg${ext}`
    );
    if (fs.existsSync(direct)) return direct;
  } else {
    const plat = process.platform === "win32" ? "win32" : process.platform;
    const arch = process.arch;
    const direct = path.join(
      process.cwd(),
      "node_modules",
      "ffprobe-static",
      "bin",
      plat,
      arch,
      `ffprobe${ext}`
    );
    if (fs.existsSync(direct)) return direct;
  }

  return null;
}

export function resolveFfmpegBinaries(): ResolvedBinaries {
  if (cachedBinaries) return cachedBinaries;

  let ffmpeg = "ffmpeg";
  let ffmpegSource: "system" | "static" = "system";
  if (!isExecutable("ffmpeg")) {
    const staticPath = resolvePackageBinary("ffmpeg-static");
    if (!staticPath) {
      throw new Error(
        "Unable to locate ffmpeg on PATH or via ffmpeg-static package."
      );
    }
    ffmpeg = staticPath;
    ffmpegSource = "static";
  }

  let ffprobe = "ffprobe";
  let ffprobeSource: "system" | "static" = "system";
  if (!isExecutable("ffprobe")) {
    const staticPath = resolvePackageBinary("ffprobe-static");
    if (!staticPath) {
      throw new Error(
        "Unable to locate ffprobe on PATH or via ffprobe-static package."
      );
    }
    ffprobe = staticPath;
    ffprobeSource = "static";
  }

  cachedBinaries = {
    ffmpeg,
    ffprobe,
    source: {
      ffmpeg: ffmpegSource,
      ffprobe: ffprobeSource,
    },
  };
  return cachedBinaries;
}
