import { NextRequest, NextResponse } from "next/server";
import { getClipJob, listSupercuts, saveSupercut } from "@/lib/store";
import { renderMultiAngleSupercut } from "@/lib/pipeline/render-supercut";
import type { ClipJob } from "@/lib/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const supercuts = await listSupercuts();
  return NextResponse.json({ supercuts });
}

export async function POST(req: NextRequest) {
  let body: { job_ids?: string[] };
  try {
    const parsedJson: unknown = await req.json();
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object." },
        { status: 400 }
      );
    }
    body = parsedJson as typeof body;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }
  try {
    const rawIds = Array.isArray(body.job_ids) ? body.job_ids : [];
    const jobIds = Array.from(
      new Set(rawIds.map((id) => String(id ?? "").trim()).filter(Boolean))
    );

    if (jobIds.length < 2 || jobIds.length > 5) {
      return NextResponse.json(
        { error: "Select between 2 and 5 distinct clips of the same song for a Supercut." },
        { status: 400 }
      );
    }

    const jobs: ClipJob[] = [];
    for (const id of jobIds) {
      const job = await getClipJob(id);
      if (!job) {
        return NextResponse.json(
          { error: `ClipJob not found: ${id}` },
          { status: 404 }
        );
      }
      if (
        job.meta?.rejected ||
        job.status === "processing" ||
        job.status === "failed"
      ) {
        return NextResponse.json(
          {
            error: `Clip ${id} is not ready for Supercut stitching (status: ${job.status}).`,
          },
          { status: 400 }
        );
      }
      jobs.push(job);
    }

    const normalizeTrack = (j: ClipJob) =>
      `${j.audio_match.artist.trim()}::${j.audio_match.track_title.trim()}`.toLowerCase();
    const baseTrack = normalizeTrack(jobs[0]);
    const mismatch = jobs.find((j) => normalizeTrack(j) !== baseTrack);
    if (mismatch) {
      return NextResponse.json(
        {
          error:
            "All selected clips must match the same artist and song to stitch a multi-angle Supercut.",
        },
        { status: 400 }
      );
    }

    const record = await renderMultiAngleSupercut(jobs);
    const saved = await saveSupercut(record);
    return NextResponse.json({ supercut: saved }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to stitch multi-angle Supercut.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
