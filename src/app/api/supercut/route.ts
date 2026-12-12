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
  try {
    const body = (await req.json()) as { job_ids?: string[] };
    const jobIds = Array.isArray(body.job_ids) ? body.job_ids : [];

    if (jobIds.length < 2 || jobIds.length > 5) {
      return NextResponse.json(
        { error: "Select between 2 and 5 clips of the same song for a Supercut." },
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
      jobs.push(job);
    }

    const baseTrack = `${jobs[0].audio_match.artist}::${jobs[0].audio_match.track_title}`.toLowerCase();
    const mismatch = jobs.find(
      (j) =>
        `${j.audio_match.artist}::${j.audio_match.track_title}`.toLowerCase() !==
        baseTrack
    );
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
