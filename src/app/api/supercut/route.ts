import { NextRequest } from "next/server";
import { getClipJob, listSupercuts, saveSupercut } from "@/lib/store";
import { renderMultiAngleSupercut } from "@/lib/pipeline/render-supercut";
import type { ClipJob } from "@/lib/schema";
import { authorizeWarRoomMutation } from "@/lib/social/auth";
import {
  checkSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { SocialError } from "@/lib/social/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAFE_JOB_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export async function GET() {
  const supercuts = await listSupercuts();
  return jsonNoStore({ supercuts });
}

export async function POST(req: NextRequest) {
  const originCheck = checkSameOrigin(req);
  if (!originCheck.ok) {
    return jsonNoStore({ error: originCheck.error }, originCheck.status);
  }

  const authCheck = authorizeWarRoomMutation(req);
  if (!authCheck.ok) {
    return jsonNoStore({ error: authCheck.error }, authCheck.status);
  }

  let body: { job_ids?: unknown };
  try {
    body = (await readSafeJsonObject(req, 32 * 1024)) as typeof body;
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Invalid JSON request body." }, 400);
  }

  try {
    const rawIds = Array.isArray(body.job_ids) ? body.job_ids : [];
    const jobIds = Array.from(
      new Set(
        rawIds
          .filter((id): id is string => typeof id === "string")
          .map((id) => id.trim())
          .filter(Boolean)
      )
    );

    if (jobIds.length < 2 || jobIds.length > 5) {
      return jsonNoStore(
        { error: "Select between 2 and 5 distinct clips of the same song for a Supercut." },
        400
      );
    }

    const jobs: ClipJob[] = [];
    for (const id of jobIds) {
      if (!SAFE_JOB_ID_RE.test(id)) {
        return jsonNoStore({ error: "Invalid ClipJob ID format." }, 400);
      }
      const job = await getClipJob(id);
      if (!job) {
        return jsonNoStore({ error: `ClipJob not found: ${id}` }, 404);
      }
      if (
        job.meta?.rejected ||
        job.status === "processing" ||
        job.status === "failed"
      ) {
        return jsonNoStore(
          {
            error: `Clip ${id} is not ready for Supercut stitching (status: ${job.status}).`,
          },
          400
        );
      }
      jobs.push(job);
    }

    const normalizeTrack = (j: ClipJob) =>
      `${j.audio_match.artist.trim()}::${j.audio_match.track_title.trim()}`.toLowerCase();
    const baseTrack = normalizeTrack(jobs[0]);
    const mismatch = jobs.find((j) => normalizeTrack(j) !== baseTrack);
    if (mismatch) {
      return jsonNoStore(
        {
          error:
            "All selected clips must match the same artist and song to stitch a multi-angle Supercut.",
        },
        400
      );
    }

    const record = await renderMultiAngleSupercut(jobs);
    const saved = await saveSupercut(record);
    return jsonNoStore({ supercut: saved }, 201);
  } catch {
    return jsonNoStore({ error: "Failed to stitch multi-angle Supercut." }, 500);
  }
}
