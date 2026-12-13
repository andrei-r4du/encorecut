import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

describe("Security Regression: Supply-Chain, Guardrails & Repo Hygiene", () => {
  it("preserves required dependencies and forbids legacy Gemini & Spotify SDKs", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(ROOT, "package.json"), "utf-8")
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    };
    const depNames = Object.keys(allDeps);

    expect(depNames).toContain("@google/genai");
    expect(depNames).toContain("ffmpeg-static");
    expect(depNames).toContain("ffprobe-static");
    expect(depNames).toContain("@resvg/resvg-js");
    expect(depNames).toContain("vitest");

    for (const name of depNames) {
      expect(name.toLowerCase()).not.toContain("generative-ai");
      expect(name.toLowerCase()).not.toContain("spotify");
    }
  });

  it("enforces secret, key, backup, and runtime artifact exclusions in .gitignore", () => {
    const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf-8");
    const lines = gitignore.split(/\r?\n/).map((l) => l.trim());

    for (const requiredRule of [
      ".env*",
      "!.env.example",
      "data/runtime/*",
      "!data/runtime/.gitkeep",
      "*.log",
      "*.pem",
      "*.key",
      "*.p12",
      "*.pfx",
      "*.jks",
      "*.bak",
      "*.tmp",
    ]) {
      expect(lines).toContain(requiredRule);
    }
  });

  it("contains no middleware.ts or proxy.ts that could buffer/truncate multipart uploads", () => {
    const forbiddenFiles = [
      "middleware.ts",
      "middleware.js",
      "proxy.ts",
      "proxy.js",
      path.join("src", "middleware.ts"),
      path.join("src", "middleware.js"),
      path.join("src", "proxy.ts"),
      path.join("src", "proxy.js"),
    ];
    for (const rel of forbiddenFiles) {
      expect(fs.existsSync(path.join(ROOT, rel))).toBe(false);
    }
  });
});
