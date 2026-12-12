import { NextRequest, NextResponse } from "next/server";
import { FanChannelSchema } from "@/lib/schema";
import { listClipJobs } from "@/lib/store";
import { processClipSubmission } from "@/lib/pipeline/orchestrator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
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
}

export async function POST(req: NextRequest) {
  try {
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
    const uploadedFiles: Array<{ buffer: Buffer; originalName: string }> = [];
    let studioAudioFile: { buffer: Buffer; originalName: string } | undefined;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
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

      const studioAudioEntry = formData.get("studio_audio");
      if (studioAudioEntry instanceof File && studioAudioEntry.size > 0) {
        const audioBuf = await studioAudioEntry.arrayBuffer();
        studioAudioFile = {
          buffer: Buffer.from(audioBuf),
          originalName: studioAudioEntry.name || "studio.mp3",
        };
      }

      const fileEntries = [
        ...formData.getAll("files"),
        ...formData.getAll("file"),
      ].filter((entry): entry is File => entry instanceof File);

      if (fileEntries.length > 0 && fileEntries.every((f) => f.size === 0)) {
        return NextResponse.json(
          { error: "Uploaded video file is empty." },
          { status: 400 }
        );
      }

      for (const entry of fileEntries) {
        if (entry.size > 0) {
          const arrayBuf = await entry.arrayBuffer();
          uploadedFiles.push({
            buffer: Buffer.from(arrayBuf),
            originalName: entry.name || "concert.mp4",
          });
        }
      }
    } else {
      let body: {
        contact?: string;
        channel?: string;
        stage_qr?: string;
        ugc_consent?: boolean;
        sample_slot_id?: string;
        audio_mode?: string;
        crowd_bed_pct?: number;
        audio_mastering?: boolean;
        manual_sync_offset_sec?: number;
        override_slot_id?: string;
        override_artist?: string;
        override_track_title?: string;
        override_preview_url?: string;
        override_cover_medium?: string;
        override_cover_xl?: string;
        override_stream_url?: string;
      };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON request body." },
          { status: 400 }
        );
      }
      contact = String(body.contact || "").trim();
      channelRaw = String(body.channel || "whatsapp").trim();
      stageQr = String(body.stage_qr || "main_stage").trim();
      ugcConsent = Boolean(body.ugc_consent);
      sampleSlotId = body.sample_slot_id?.trim() || undefined;
      if (
        body.audio_mode === "eq_master" ||
        body.audio_mode === "replace" ||
        body.audio_mode === "blend"
      ) {
        audioMode = body.audio_mode;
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
      overrideSlotId = body.override_slot_id?.trim() || undefined;
      overrideArtist = body.override_artist?.trim() || undefined;
      overrideTrackTitle = body.override_track_title?.trim() || undefined;
      overridePreviewUrl = body.override_preview_url?.trim() || undefined;
      overrideCoverMedium = body.override_cover_medium?.trim() || undefined;
      overrideCoverXl = body.override_cover_xl?.trim() || undefined;
      overrideStreamUrl = body.override_stream_url?.trim() || undefined;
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

    const job = await processClipSubmission({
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

    return NextResponse.json({ job }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to process concert clip.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
