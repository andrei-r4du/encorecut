import { z } from "zod";

export const JobStatusSchema = z.enum([
  "completed",
  "needs_review",
  "processing",
  "failed",
]);

export const FanChannelSchema = z.enum(["whatsapp", "sms", "email"]);

export const MatchMethodSchema = z.enum([
  "acrcloud",
  "deepgram_timetable_fallback",
]);

export const ArtistApprovalSchema = z.enum(["auto_approved", "pending_review"]);

export const CrowdSentimentSchema = z.enum([
  "euphoric",
  "high_energy",
  "chill",
]);

export const DetectedSponsorSchema = z.object({
  brand: z.string().min(1),
  visible_sec: z.number().min(0),
  confidence: z.number().min(0).max(1),
});

export const KineticCaptionSchema = z.object({
  start_sec: z.number().min(0),
  end_sec: z.number().min(0),
  text: z.string().min(1),
  highlight_word: z.string().default(""),
});

export const FanSchema = z.object({
  contact: z.string(),
  channel: FanChannelSchema,
  ugc_consent: z.boolean(),
  stage_qr: z.string().min(1),
});

export const AudioMatchSchema = z.object({
  artist: z.string().min(1),
  track_title: z.string().min(1),
  match_method: MatchMethodSchema,
  confidence: z.number().min(0).max(1),
  sync_offset_sec: z.number().min(0),
  studio_preview_url: z.string().min(1),
});

export const VideoAnalysisSchema = z.object({
  peak_start_sec: z.number().min(0),
  peak_end_sec: z.number().min(0),
  viral_score: z.number().min(0).max(100),
  brand_safe: z.boolean(),
  detected_sponsors: z.array(DetectedSponsorSchema),
});

export const OutputsSchema = z.object({
  raw_video_url: z.string().min(1),
  rendered_reel_url: z.string(),
  artist_approval: ArtistApprovalSchema,
  compute_cost_usd: z.number().min(0),
});

export const ClipJobMetaSchema = z
  .object({
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
    stage_label: z.string().optional(),
    crowd_sentiment: CrowdSentimentSchema.optional(),
    kinetic_captions: z.array(KineticCaptionSchema).optional(),
    stream_url: z.string().optional(),
    ticket_url: z.string().optional(),
    album_cover_xl: z.string().optional(),
    album_cover_medium: z.string().optional(),
    pipeline_stage: z.string().optional(),
    review_reason: z.string().optional(),
    rejected: z.boolean().optional(),
    fallback_used: z.boolean().optional(),
    error_message: z.string().optional(),
    source_clip_count: z.number().int().min(1).optional(),
    duration_sec: z.number().min(0).optional(),
    audio_mode: z.enum(["eq_master", "replace", "blend"]).optional(),
    crowd_bed_pct: z.number().min(0).max(100).optional(),
    audio_mastering: z.boolean().optional(),
    mastering_chain: z.string().optional(),
    raw_mean_db: z.number().optional(),
    raw_peak_db: z.number().optional(),
    mastered_mean_db: z.number().optional(),
    mastered_peak_db: z.number().optional(),
    approved_at: z.string().optional(),
    sync_status: z
      .enum([
        "locked",
        "outside_preview_window",
        "eq_original",
        "manual_offset",
      ])
      .optional(),
    sync_confidence: z.number().min(0).max(1).optional(),
    sync_note: z.string().optional(),
    sync_tempo_ratio: z.number().optional(),
    custom_studio_audio: z.boolean().optional(),
    track_override_used: z.boolean().optional(),
    detection_source: z.string().optional(),
    /** Where detected_sponsors came from: measured by Gemini, timetable estimate, or none. */
    sponsor_source: z
      .enum(["gemini_detected", "timetable_estimate", "not_analyzed"])
      .optional(),
    /** Time intervals (clip timeline) in which each detected brand is on screen. */
    sponsor_appearances: z
      .array(
        z.object({
          brand: z.string().min(1),
          start_sec: z.number().min(0),
          end_sec: z.number().min(0),
        })
      )
      .optional(),
    social_post_id: z.string().optional(),
    adapters: z
      .object({
        audio: z.string(),
        video: z.string(),
        preview: z.string(),
      })
      .optional(),
  })
  .optional();

/**
 * Locked ClipJob data contract.
 * Top-level keys are strictly validated; any UI/pipeline helpers belong only inside `meta`.
 */
export const ClipJobSchema = z
  .object({
    job_id: z.string().min(1),
    status: JobStatusSchema,
    fan: FanSchema,
    audio_match: AudioMatchSchema,
    video_analysis: VideoAnalysisSchema,
    outputs: OutputsSchema,
    meta: ClipJobMetaSchema,
  })
  .strict();

export type ClipJob = z.infer<typeof ClipJobSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type FanChannel = z.infer<typeof FanChannelSchema>;
export type MatchMethod = z.infer<typeof MatchMethodSchema>;
export type ArtistApproval = z.infer<typeof ArtistApprovalSchema>;
export type DetectedSponsor = z.infer<typeof DetectedSponsorSchema>;
export type KineticCaption = z.infer<typeof KineticCaptionSchema>;
export type CrowdSentiment = z.infer<typeof CrowdSentimentSchema>;

export const ArtistSettingSchema = z.object({
  artist: z.string().min(1),
  manual_review_required: z.boolean(),
  default_stage_qr: z.string().min(1),
  updated_at: z.string(),
});

export type ArtistSetting = z.infer<typeof ArtistSettingSchema>;

export const SupercutRecordSchema = z.object({
  supercut_id: z.string().min(1),
  artist: z.string().min(1),
  track_title: z.string().min(1),
  source_job_ids: z.array(z.string().min(1)).min(2).max(5),
  rendered_url: z.string().min(1),
  duration_sec: z.number().min(0),
  created_at: z.string(),
});

export type SupercutRecord = z.infer<typeof SupercutRecordSchema>;

export const FESTIVAL_SPONSORS = [
  "Coca-Cola",
  "Banca Transilvania",
  "eMAG",
  "Bumbu",
  "Ursus",
] as const;
