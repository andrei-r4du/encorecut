import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  DEFAULT_VISUAL_CONFIG,
  VisualConfigSchema,
  cloneVisualConfig,
} from "@/lib/graphics-engine/visual-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function configPath(): string {
  return path.join(process.cwd(), "src", "lib", "graphics-engine", "visual-config.json");
}

export async function GET() {
  let config = cloneVisualConfig(DEFAULT_VISUAL_CONFIG);
  try {
    const parsed = VisualConfigSchema.safeParse(JSON.parse(fs.readFileSync(configPath(), "utf8")));
    if (parsed.success) config = parsed.data;
  } catch {
    // Missing or malformed file: fall back to bundled defaults.
  }
  return NextResponse.json({ ok: true, config, writable: process.env.NODE_ENV === "development" });
}

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") {
    return NextResponse.json(
      { ok: false, error: "Saving visual-config.json is only allowed in development mode." },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Request body must be valid JSON." }, { status: 400 });
  }

  const parsed = VisualConfigSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Invalid visual config.", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const target = configPath();
  const tmp = path.join(
    path.dirname(target),
    `.visual-config.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, JSON.stringify(parsed.data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    return NextResponse.json(
      { ok: false, error: `Failed to write visual-config.json: ${(err as Error).message}` },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, config: parsed.data });
}
