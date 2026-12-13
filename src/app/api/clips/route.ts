import { NextRequest, NextResponse } from "next/server";
import { FanChannelSchema, type ClipJob } from "@/lib/schema";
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
import {
  getSessionFromRequest,
  isWarRoomOperator,
} from "@/lib/social/auth";
import {
  checkSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { createSocialPost, SocialError } from "@/lib/social/store";
import {
  AudioModeBadgeSchema,
  CreatePostBodySchema,
  type AudioModeBadge,
} from "@/lib/social/schema";
import { isSafeHttpOrRelativeUrl } from "@/lib/ffmpeg/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Upload size caps: route handlers do not apply the Pages-API 4MB limit, so
// without these a single multi-GB body would be buffered in RAM (OOM / trivial DoS).
const MAX_TOTAL_UPLOAD_BYTES = 400 * 1024 * 1024; // 400 MB across all attachments
const MAX_VIDEO_FILE_BYTES = 150 * 1024 * 1024; // 150 MB per concert clip
const MAX_STUDIO_AUDIO_BYTES = 50 * 1024 * 1024; // 50 MB for the studio track
const MAX_JSON_BODY_BYTES = 256 * 1024; // 256 KB for JSON submissions

function tooLargeError(message: string): NextResponse {
  return jsonNoStore({ error: message }, 413);
}

function sanitizeText(value: string, maxLen = 200): string {
  return value
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .trim()
    .slice(0, maxLen);
}

function readOptionalTrimmedString(
  obj: Record<string, unknown>,
  key: string,
  maxLen = 200
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  const raw = obj[key];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "string") {
    return { ok: false, error: `Field "${key}" must be a string.` };
  }
  const trimmed = sanitizeText(raw, maxLen);
  return { ok: true, value: trimmed || undefined };
}

function redactJobForPublic(job: ClipJob): ClipJob {
  if (!job.fan.contact) return job;
  return {
    ...job,
    fan: {
      ...job.fan,
      contact: "[redacted]",
    },
  };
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

    const canViewPii = isWarRoomOperator(req);
    const responseJobs = canViewPii ? jobs : jobs.map(redactJobForPublic);

    return jsonNoStore({ jobs: responseJobs });
  } catch {
    return jsonNoStore({ error: "Failed to list concert clips." }, 500);
  }
}

export async function POST(req: NextRequest) {
  const originCheck = checkSameOrigin(req);
  if (!originCheck.ok) {
    return jsonNoStore({ error: originCheck.error }, originCheck.status);
  }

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
            : jsonNoStore({ error: err.message }, 400);
        }
        throw err;
      }
      const fields = diskUpload.fields;
      const formData = { get: (key: string): string | null => fields.get(key) ?? null };
      contact = sanitizeText(String(formData.get("contact") || ""), 160);
      channelRaw = sanitizeText(String(formData.get("channel") || "whatsapp"), 32);
      stageQr = sanitizeText(
        String(formData.get("stage_qr") || "main_stage"),
        64
      );
      ugcConsent =
        String(formData.get("ugc_consent") || "").toLowerCase() === "true";
      const sampleVal = formData.get("sample_slot_id");
      if (sampleVal && String(sampleVal).trim()) {
        sampleSlotId = sanitizeText(String(sampleVal), 120);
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
        if (Number.isFinite(parsedSync) && parsedSync >= 0 && parsedSync <= 3600) {
          manualSyncOffsetSec = parsedSync;
        }
      }
      const ovSlot = sanitizeText(String(formData.get("override_slot_id") || ""), 120);
      if (ovSlot) overrideSlotId = ovSlot;
      const ovArtist = sanitizeText(String(formData.get("override_artist") || ""), 120);
      if (ovArtist) overrideArtist = ovArtist;
      const ovTrack = sanitizeText(String(formData.get("override_track_title") || ""), 160);
      if (ovTrack) overrideTrackTitle = ovTrack;
      const ovPreview = sanitizeText(String(formData.get("override_preview_url") || ""), 1024);
      if (ovPreview) overridePreviewUrl = ovPreview;
      const ovCoverMed = sanitizeText(String(formData.get("override_cover_medium") || ""), 1024);
      if (ovCoverMed) overrideCoverMedium = ovCoverMed;
      const ovCoverXl = sanitizeText(String(formData.get("override_cover_xl") || ""), 1024);
      if (ovCoverXl) overrideCoverXl = ovCoverXl;
      const ovStream = sanitizeText(String(formData.get("override_stream_url") || ""), 1024);
      if (ovStream) overrideStreamUrl = ovStream;

      publishToFeed =
        String(formData.get("publish_to_feed") || "").toLowerCase() === "true";
      const captionVal = sanitizeText(String(formData.get("caption") || ""), 400);
      if (captionVal) postCaption = captionVal;
      const tagsRaw = formData.get("tags");
      if (tagsRaw && String(tagsRaw).trim()) {
        const s = String(tagsRaw).trim();
        try {
          const parsedTags = JSON.parse(s);
          if (Array.isArray(parsedTags)) {
            postTags = parsedTags.slice(0, 12).map((t) => sanitizeText(String(t), 40));
          }
        } catch {
          postTags = s
            .split(",")
            .slice(0, 12)
            .map((t) => sanitizeText(t, 40))
            .filter(Boolean);
        }
      }
      const badgeParsed = AudioModeBadgeSchema.safeParse(
        String(formData.get("audio_mode_badge") || "").trim()
      );
      if (badgeParsed.success) postAudioModeBadge = badgeParsed.data;
      const gHandle = sanitizeText(String(formData.get("guest_handle") || ""), 64);
      if (gHandle) guestHandle = gHandle;
      const gDisplay = sanitizeText(String(formData.get("guest_display_name") || ""), 64);
      if (gDisplay) guestDisplayName = gDisplay;

      const studioUpload = diskUpload.files.find(
        (f) => f.field === "studio_audio" && f.size > 0
      );
      if (studioUpload) {
        studioAudioFile = {
          tempPath: studioUpload.tempPath,
          size: studioUpload.size,
          originalName: studioUpload.originalName || "studio.mp3",
          mimeType: studioUpload.mimeType,
        };
      }

      const videoUploads = diskUpload.files.filter(
        (f) => f.field === "files" || f.field === "file"
      );
      if (videoUploads.length > 0 && videoUploads.every((f) => f.size === 0)) {
        return jsonNoStore(
          { error: "Uploaded video file is empty." },
          400
        );
      }
      for (const entry of videoUploads) {
        if (entry.size > 0) {
          uploadedFiles.push({
            tempPath: entry.tempPath,
            size: entry.size,
            originalName: entry.originalName || "concert.mp4",
            mimeType: entry.mimeType,
          });
        }
      }
    } else {
      let body: Record<string, unknown>;
      try {
        body = await readSafeJsonObject(req, MAX_JSON_BODY_BYTES);
      } catch (err) {
        if (err instanceof SocialError) {
          return jsonNoStore({ error: err.message }, err.status);
        }
        return jsonNoStore({ error: "Invalid JSON request body." }, 400);
      }

      const strFields = [
        ["contact", 160],
        ["channel", 32],
        ["stage_qr", 64],
        ["sample_slot_id", 120],
        ["audio_mode", 32],
        ["override_slot_id", 120],
        ["override_artist", 120],
        ["override_track_title", 160],
        ["override_preview_url", 1024],
        ["override_cover_medium", 1024],
        ["override_cover_xl", 1024],
        ["override_stream_url", 1024],
        ["caption", 400],
        ["audio_mode_badge", 32],
        ["guest_handle", 64],
        ["guest_display_name", 64],
      ] as const;
      const parsedStr: Partial<Record<(typeof strFields)[number][0], string>> = {};
      for (const [field, maxLen] of strFields) {
        const res = readOptionalTrimmedString(body, field, maxLen);
        if (!res.ok) {
          return jsonNoStore({ error: res.error }, 400);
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
        body.manual_sync_offset_sec >= 0 &&
        body.manual_sync_offset_sec <= 3600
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
          return jsonNoStore(
            { error: 'Field "tags" must be an array of strings.' },
            400
          );
        }
        postTags = body.tags.slice(0, 12).map((t) => sanitizeText(t, 40));
      }
      const badgeParsed = AudioModeBadgeSchema.safeParse(parsedStr.audio_mode_badge);
      if (badgeParsed.success) postAudioModeBadge = badgeParsed.data;
      guestHandle = parsedStr.guest_handle;
      guestDisplayName = parsedStr.guest_display_name;
    }

    // Validate external metadata URLs against unsafe schemes (javascript:, data:, file:, etc.)
    for (const [label, urlVal] of [
      ["override_cover_medium", overrideCoverMedium],
      ["override_cover_xl", overrideCoverXl],
      ["override_stream_url", overrideStreamUrl],
    ] as const) {
      if (urlVal && !isSafeHttpOrRelativeUrl(urlVal)) {
        return jsonNoStore(
          { error: `Invalid URL scheme for "${label}".` },
          400
        );
      }
    }

    if (!ugcConsent) {
      return jsonNoStore(
        {
          error:
            "UGC clearance consent must be checked to unlock your HD reel.",
        },
        400
      );
    }

    const parsedChannel = FanChannelSchema.safeParse(channelRaw);
    if (!parsedChannel.success) {
      return jsonNoStore(
        { error: "Invalid fan channel. Must be whatsapp, sms, or email." },
        400
      );
    }

    if (uploadedFiles.length > 3) {
      return jsonNoStore(
        { error: "Please upload between 1 and 3 concert clips." },
        400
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
        return jsonNoStore(
          { error: firstIssue?.message || "Invalid Pulse Feed post fields." },
          400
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
      return jsonNoStore({ job: finalJob, socialPost }, 201);
    }

    return jsonNoStore({ job: finalJob }, 201);
  } catch (err) {
    if (err instanceof ClipInputError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    return jsonNoStore({ error: "Failed to process concert clip." }, 500);
  } finally {
    // Anything the pipeline did not move into data/runtime (rejected or failed uploads).
    diskUpload?.cleanup();
  }
}
