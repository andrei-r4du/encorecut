import { NextRequest, NextResponse } from "next/server";
import { FanChannelSchema } from "@/lib/schema";
import { listClipJobs, updateClipJob } from "@/lib/store";
import {
  ClipInputError,
  processClipSubmission,
  type UploadedMedia,
} from "@/lib/pipeline/orchestrator";
import {
  parseMultipartToDisk,
  UploadError,
  type DiskUpload,
} from "@/lib/upload/multipart-to-disk";
import { getSessionFromRequest } from "@/lib/social/auth";
import { createSocialPost, SocialError } from "@/lib/social/store";
import {
  AudioModeBadgeSchema,
  CreatePostBodySchema,
  type AudioModeBadge,
} from "@/lib/social/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Upload size caps: route handlers do not apply the Pages-API 4MB limit, so
// without these a single multi-GB body would be buffered in RAM (OOM / trivial DoS).
const MAX_TOTAL_UPLOAD_BYTES = 400 * 1024 * 1024; // 400 MB across all attachments
const MAX_VIDEO_FILE_BYTES = 150 * 1024 * 1024; // 150 MB per concert clip
const MAX_STUDIO_AUDIO_BYTES = 50 * 1024 * 1024; // 50 MB for the studio track

function tooLargeError(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 413 });
}

function readOptionalTrimmedString(
  obj: Record<string, unknown>,
  key: string
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  const raw = obj[key];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "string") {
    return { ok: false, error: `Field "${key}" must be a string.` };
  }
  const trimmed = raw.trim();
  return { ok: true, value: trimmed || undefined };
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const artistFilter = searchParams.get("artist")?.trim().toLowerCase();
    const stageFilter = searchParams.get("stage_qr")?.trim();
    const statusFilter = searchParams.get("status")?.trim();
    const sponsorFilter = searchParams.get("sponsor")?.trim().toLowerCase();

    let jobs = await listClipJobs();

    if (artistFilter) {
      jobs = jobs.filter(
        (j) => j.audio_match.artist.toLowerCase() === artistFilter
      );
    }
    if (stageFilter) {
      jobs = jobs.filter((j) => j.fan.stage_qr === stageFilter);
    }
    if (statusFilter) {
      jobs = jobs.filter((j) => j.status === statusFilter);
    }
    if (sponsorFilter) {
      jobs = jobs.filter((j) =>
        j.video_analysis.detected_sponsors.some(
          (s) => s.brand.toLowerCase() === sponsorFilter
        )
      );
    }

    return NextResponse.json({ jobs });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to list concert clips.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  let diskUpload: DiskUpload | null = null;
  try {
    // Cheap pre-gate before any body parsing happens: reject oversized bodies
    // based on Content-Length (approximate; enforced again per-file below).
    const contentLength = Number(req.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_TOTAL_UPLOAD_BYTES) {
      return tooLargeError(
        "Upload too large. Maximum total upload size is 400 MB."
      );
    }

    const contentType = req.headers.get("content-type") || "";
    let contact = "";
    let channelRaw = "whatsapp";
    let stageQr = "main_stage";
    let ugcConsent = false;
    let sampleSlotId: string | undefined;
    let audioMode: "eq_master" | "replace" | "blend" = "replace";
    let crowdBedPct: number | undefined;
    let audioMastering = true;
    let manualSyncOffsetSec: number | undefined;
    let overrideSlotId: string | undefined;
    let overrideArtist: string | undefined;
    let overrideTrackTitle: string | undefined;
    let overridePreviewUrl: string | undefined;
    let overrideCoverMedium: string | undefined;
    let overrideCoverXl: string | undefined;
    let overrideStreamUrl: string | undefined;
    let publishToFeed = false;
    let postCaption: string | undefined;
    let postTags: string[] | undefined;
    let postAudioModeBadge: AudioModeBadge | undefined;
    let guestHandle: string | undefined;
    let guestDisplayName: string | undefined;
    const uploadedFiles: UploadedMedia[] = [];
    let studioAudioFile: UploadedMedia | undefined;

    if (contentType.includes("multipart/form-data")) {
      // Stream files to disk (bounded memory, limits enforced while bytes arrive).
      try {
        diskUpload = await parseMultipartToDisk(req, {
          totalBytes: MAX_TOTAL_UPLOAD_BYTES,
          maxFiles: 4, // up to 3 concert clips + 1 studio track
          perField: {
            files: MAX_VIDEO_FILE_BYTES,
            file: MAX_VIDEO_FILE_BYTES,
            studio_audio: MAX_STUDIO_AUDIO_BYTES,
          },
          describe: (field, name) =>
            field === "studio_audio"
              ? "Studio audio exceeds the 50 MB limit."
              : `"${name}" exceeds the 150 MB per-clip limit.`,
        });
      } catch (err) {
        if (err instanceof UploadError) {
          return err.status === 413
            ? tooLargeError(err.message)
            : NextResponse.json({ error: err.message }, { status: 400 });
        }
        throw err;
      }
      const fields = diskUpload.fields;
      const formData = { get: (key: string): string | null => fields.get(key) ?? null };
      contact = String(formData.get("contact") || "").trim();
      channelRaw = String(formData.get("channel") || "whatsapp").trim();
      stageQr = String(
        formData.get("stage_qr") || "main_stage"
      ).trim();
      ugcConsent =
        String(formData.get("ugc_consent") || "").toLowerCase() === "true";
      const sampleVal = formData.get("sample_slot_id");
      if (sampleVal && String(sampleVal).trim()) {
        sampleSlotId = String(sampleVal).trim();
      }
      const modeVal = String(formData.get("audio_mode") || "").trim().toLowerCase();
      if (
        modeVal === "eq_master" ||
        modeVal === "replace" ||
        modeVal === "blend"
      ) {
        audioMode = modeVal;
      }
      const crowdRaw = formData.get("crowd_bed_pct");
      if (crowdRaw !== null && String(crowdRaw).trim() !== "") {
        const parsedPct = Number(crowdRaw);
        if (Number.isFinite(parsedPct)) crowdBedPct = parsedPct;
      }
      const masterVal = formData.get("audio_mastering");
      if (masterVal !== null && String(masterVal).toLowerCase() === "false") {
        audioMastering = false;
      }
      const manualSyncRaw = formData.get("manual_sync_offset_sec");
      if (manualSyncRaw !== null && String(manualSyncRaw).trim() !== "") {
        const parsedSync = Number(manualSyncRaw);
        if (Number.isFinite(parsedSync) && parsedSync >= 0) {
          manualSyncOffsetSec = parsedSync;
        }
      }
      const ovSlot = String(formData.get("override_slot_id") || "").trim();
      if (ovSlot) overrideSlotId = ovSlot;
      const ovArtist = String(formData.get("override_artist") || "").trim();
      if (ovArtist) overrideArtist = ovArtist;
      const ovTrack = String(formData.get("override_track_title") || "").trim();
      if (ovTrack) overrideTrackTitle = ovTrack;
      const ovPreview = String(formData.get("override_preview_url") || "").trim();
      if (ovPreview) overridePreviewUrl = ovPreview;
      const ovCoverMed = String(formData.get("override_cover_medium") || "").trim();
      if (ovCoverMed) overrideCoverMedium = ovCoverMed;
      const ovCoverXl = String(formData.get("override_cover_xl") || "").trim();
      if (ovCoverXl) overrideCoverXl = ovCoverXl;
      const ovStream = String(formData.get("override_stream_url") || "").trim();
      if (ovStream) overrideStreamUrl = ovStream;

      publishToFeed =
        String(formData.get("publish_to_feed") || "").toLowerCase() === "true";
      const captionVal = String(formData.get("caption") || "").trim();
      if (captionVal) postCaption = captionVal;
      const tagsRaw = formData.get("tags");
      if (tagsRaw && String(tagsRaw).trim()) {
        const s = String(tagsRaw).trim();
        try {
          const parsedTags = JSON.parse(s);
          if (Array.isArray(parsedTags)) {
            postTags = parsedTags.map((t) => String(t));
          }
        } catch {
          postTags = s.split(",").map((t) => t.trim()).filter(Boolean);
        }
      }
      const badgeParsed = AudioModeBadgeSchema.safeParse(
        String(formData.get("audio_mode_badge") || "").trim()
      );
      if (badgeParsed.success) postAudioModeBadge = badgeParsed.data;
      const gHandle = String(formData.get("guest_handle") || "").trim();
      if (gHandle) guestHandle = gHandle;
      const gDisplay = String(formData.get("guest_display_name") || "").trim();
      if (gDisplay) guestDisplayName = gDisplay;

      const studioUpload = diskUpload.files.find(
        (f) => f.field === "studio_audio" && f.size > 0
      );
      if (studioUpload) {
        studioAudioFile = {
          tempPath: studioUpload.tempPath,
          size: studioUpload.size,
          originalName: studioUpload.originalName || "studio.mp3",
        };
      }

      const videoUploads = diskUpload.files.filter(
        (f) => f.field === "files" || f.field === "file"
      );
      if (videoUploads.length > 0 && videoUploads.every((f) => f.size === 0)) {
        return NextResponse.json(
          { error: "Uploaded video file is empty." },
          { status: 400 }
        );
      }
      for (const entry of videoUploads) {
        if (entry.size > 0) {
          uploadedFiles.push({
            tempPath: entry.tempPath,
            size: entry.size,
            originalName: entry.originalName || "concert.mp4",
          });
        }
      }
    } else {
      let body: Record<string, unknown>;
      try {
        const parsedJson: unknown = await req.json();
        if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
          return NextResponse.json(
            { error: "Request body must be a JSON object." },
            { status: 400 }
          );
        }
        body = parsedJson as Record<string, unknown>;
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON request body." },
          { status: 400 }
        );
      }

      const strFields = [
        "contact",
        "channel",
        "stage_qr",
        "sample_slot_id",
        "audio_mode",
        "override_slot_id",
        "override_artist",
        "override_track_title",
        "override_preview_url",
        "override_cover_medium",
        "override_cover_xl",
        "override_stream_url",
        "caption",
        "audio_mode_badge",
        "guest_handle",
        "guest_display_name",
      ] as const;
      const parsedStr: Partial<Record<(typeof strFields)[number], string>> = {};
      for (const field of strFields) {
        const res = readOptionalTrimmedString(body, field);
        if (!res.ok) {
          return NextResponse.json({ error: res.error }, { status: 400 });
        }
        parsedStr[field] = res.value;
      }

      contact = parsedStr.contact ?? "";
      channelRaw = parsedStr.channel ?? "whatsapp";
      stageQr = parsedStr.stage_qr ?? "main_stage";
      ugcConsent = Boolean(body.ugc_consent);
      sampleSlotId = parsedStr.sample_slot_id;
      if (
        parsedStr.audio_mode === "eq_master" ||
        parsedStr.audio_mode === "replace" ||
        parsedStr.audio_mode === "blend"
      ) {
        audioMode = parsedStr.audio_mode;
      }
      if (typeof body.crowd_bed_pct === "number" && Number.isFinite(body.crowd_bed_pct)) {
        crowdBedPct = body.crowd_bed_pct;
      }
      if (typeof body.audio_mastering === "boolean") {
        audioMastering = body.audio_mastering;
      }
      if (
        typeof body.manual_sync_offset_sec === "number" &&
        Number.isFinite(body.manual_sync_offset_sec) &&
        body.manual_sync_offset_sec >= 0
      ) {
        manualSyncOffsetSec = body.manual_sync_offset_sec;
      }
      overrideSlotId = parsedStr.override_slot_id;
      overrideArtist = parsedStr.override_artist;
      overrideTrackTitle = parsedStr.override_track_title;
      overridePreviewUrl = parsedStr.override_preview_url;
      overrideCoverMedium = parsedStr.override_cover_medium;
      overrideCoverXl = parsedStr.override_cover_xl;
      overrideStreamUrl = parsedStr.override_stream_url;
      publishToFeed = Boolean(body.publish_to_feed);
      postCaption = parsedStr.caption;
      if (body.tags !== undefined && body.tags !== null) {
        if (!Array.isArray(body.tags) || !body.tags.every((t) => typeof t === "string")) {
          return NextResponse.json(
            { error: 'Field "tags" must be an array of strings.' },
            { status: 400 }
          );
        }
        postTags = body.tags;
      }
      const badgeParsed = AudioModeBadgeSchema.safeParse(parsedStr.audio_mode_badge);
      if (badgeParsed.success) postAudioModeBadge = badgeParsed.data;
      guestHandle = parsedStr.guest_handle;
      guestDisplayName = parsedStr.guest_display_name;
    }

    if (!ugcConsent) {
      return NextResponse.json(
        {
          error:
            "UGC clearance consent must be checked to unlock your HD reel.",
        },
        { status: 400 }
      );
    }

    const parsedChannel = FanChannelSchema.safeParse(channelRaw);
    if (!parsedChannel.success) {
      return NextResponse.json(
        { error: "Invalid fan channel. Must be whatsapp, sms, or email." },
        { status: 400 }
      );
    }

    if (uploadedFiles.length > 3) {
      return NextResponse.json(
        { error: "Please upload between 1 and 3 concert clips." },
        { status: 400 }
      );
    }

    // Fail fast on invalid Pulse Feed fields BEFORE running a 20-30s FFmpeg render.
    if (publishToFeed) {
      const feedCheck = CreatePostBodySchema.safeParse({
        caption: postCaption,
        tags: postTags,
        audioModeBadge: postAudioModeBadge,
        guestHandle,
        guestDisplayName,
      });
      if (!feedCheck.success) {
        const firstIssue = feedCheck.error.issues[0];
        return NextResponse.json(
          { error: firstIssue?.message || "Invalid Pulse Feed post fields." },
          { status: 400 }
        );
      }
    }

    let finalJob = await processClipSubmission({
      uploadedFiles: uploadedFiles.length > 0 ? uploadedFiles : undefined,
      studioAudioFile,
      sampleSlotId,
      contact,
      channel: parsedChannel.data,
      ugcConsent,
      stageQr,
      audioMode,
      crowdBedPct,
      audioMastering,
      manualSyncOffsetSec,
      overrideSlotId,
      overrideArtist,
      overrideTrackTitle,
      overridePreviewUrl,
      overrideCoverMedium,
      overrideCoverXl,
      overrideStreamUrl,
    });

    if (publishToFeed && finalJob.outputs.rendered_reel_url) {
      const session = getSessionFromRequest(req);
      const socialPost = await createSocialPost(
        {
          job: finalJob,
          caption: postCaption,
          tags: postTags,
          audioModeBadge: postAudioModeBadge,
          guestHandle,
          guestDisplayName,
        },
        session?.userId ?? null
      );
      finalJob = await updateClipJob({
        ...finalJob,
        meta: {
          ...finalJob.meta,
          social_post_id: socialPost.id,
        },
      });
      return NextResponse.json({ job: finalJob, socialPost }, { status: 201 });
    }

    return NextResponse.json({ job: finalJob }, { status: 201 });
  } catch (err) {
    if (err instanceof ClipInputError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof SocialError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message =
      err instanceof Error ? err.message : "Failed to process concert clip.";
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    // Anything the pipeline did not move into data/runtime (rejected or failed uploads).
    diskUpload?.cleanup();
  }
}
