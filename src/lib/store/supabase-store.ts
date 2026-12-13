import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  ArtistSettingSchema,
  ClipJobSchema,
  SupercutRecordSchema,
  type ArtistSetting,
  type ClipJob,
  type SupercutRecord,
} from "@/lib/schema";

let cachedAdminClient: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

export function getSupabaseAdmin(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedAdminClient) {
    cachedAdminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      }
    );
  }
  return cachedAdminClient;
}

export async function readSupabaseJobs(): Promise<ClipJob[]> {
  const client = getSupabaseAdmin();
  if (!client) return [];
  const { data, error } = await client
    .from("clip_jobs")
    .select("job_id, status, fan, audio_match, video_analysis, outputs, meta")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error || !data) return [];
  const jobs: ClipJob[] = [];
  for (const row of data) {
    const parsed = ClipJobSchema.safeParse(row);
    if (parsed.success) jobs.push(parsed.data);
  }
  return jobs;
}

export async function getSupabaseJob(jobId: string): Promise<ClipJob | null> {
  const client = getSupabaseAdmin();
  if (!client) return null;
  const { data, error } = await client
    .from("clip_jobs")
    .select("job_id, status, fan, audio_match, video_analysis, outputs, meta")
    .eq("job_id", jobId)
    .maybeSingle();

  if (error || !data) return null;
  const parsed = ClipJobSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export async function upsertSupabaseJob(job: ClipJob): Promise<ClipJob> {
  const validated = ClipJobSchema.parse(job);
  const client = getSupabaseAdmin();
  if (!client) return validated;
  // supabase-js resolves with { error } instead of rejecting on API errors —
  // surface it so the resilience fallback in store/index.ts can actually fire.
  const { error } = await client.from("clip_jobs").upsert(
    {
      job_id: validated.job_id,
      status: validated.status,
      fan: validated.fan,
      audio_match: validated.audio_match,
      video_analysis: validated.video_analysis,
      outputs: validated.outputs,
      meta: validated.meta ?? {},
      updated_at: new Date().toISOString(),
    },
    { onConflict: "job_id" }
  );
  if (error) throw error;
  return validated;
}

export async function readSupabaseArtistSettings(): Promise<ArtistSetting[]> {
  const client = getSupabaseAdmin();
  if (!client) return [];
  const { data, error } = await client
    .from("artist_settings")
    .select("artist, manual_review_required, default_stage_qr, updated_at");
  if (error || !data) return [];
  return data
    .map((r) => ArtistSettingSchema.safeParse(r))
    .filter((r) => r.success)
    .map((r) => r.data);
}

export async function upsertSupabaseArtistSetting(
  setting: ArtistSetting
): Promise<ArtistSetting> {
  const validated = ArtistSettingSchema.parse(setting);
  const client = getSupabaseAdmin();
  if (!client) return validated;
  const { error } = await client
    .from("artist_settings")
    .upsert(validated, { onConflict: "artist" });
  if (error) throw error;
  return validated;
}

export async function readSupabaseSupercuts(): Promise<SupercutRecord[]> {
  const client = getSupabaseAdmin();
  if (!client) return [];
  const { data, error } = await client
    .from("supercuts")
    .select(
      "supercut_id, artist, track_title, source_job_ids, rendered_url, duration_sec, created_at"
    )
    .order("created_at", { ascending: false })
    .limit(50);
  if (error || !data) return [];
  return data
    .map((r) => SupercutRecordSchema.safeParse(r))
    .filter((r) => r.success)
    .map((r) => r.data);
}

export async function insertSupabaseSupercut(
  record: SupercutRecord
): Promise<SupercutRecord> {
  const validated = SupercutRecordSchema.parse(record);
  const client = getSupabaseAdmin();
  if (!client) return validated;
  const { error } = await client.from("supercuts").insert(validated);
  if (error) throw error;
  return validated;
}
