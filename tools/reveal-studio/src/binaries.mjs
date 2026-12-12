import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import ffmpegStatic from "ffmpeg-static";
import ffprobeStatic from "ffprobe-static";

function isExecutableFile(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

function findOnPath(cmd) {
  try {
    const lookup = process.platform === "win32" ? "where.exe" : "which";
    const out = execFileSync(lookup, [cmd], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    return first && isExecutableFile(first) ? first : null;
  } catch {
    return null;
  }
}

export function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH && isExecutableFile(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  const onPath = findOnPath(process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  if (onPath) return onPath;
  if (isExecutableFile(ffmpegStatic)) return ffmpegStatic;
  throw new Error("Could not find an executable FFmpeg binary (PATH or ffmpeg-static).");
}

export function resolveFfprobe() {
  if (process.env.FFPROBE_PATH && isExecutableFile(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  const onPath = findOnPath(process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
  if (onPath) return onPath;
  if (ffprobeStatic?.path && isExecutableFile(ffprobeStatic.path)) {
    return ffprobeStatic.path;
  }
  throw new Error("Could not find an executable FFprobe binary (PATH or ffprobe-static).");
}

export function resolveBrowserExecutable() {
  if (process.env.CHROME_PATH && isExecutableFile(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  const candidates = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || "";
    const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
    const programFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    candidates.push(
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    );
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}
