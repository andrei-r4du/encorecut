import type { ArtistSetting, ClipJob, SupercutRecord } from "@/lib/schema";
import { emitWarRoomEvent } from "./events";
import {
  getLocalJob,
  insertLocalSupercut,
  readLocalArtistSettings,
  readLocalJobs,
  readLocalSupercuts,
  updateLocalArtistSetting,
  upsertLocalJob,
} from "./local-store";
import {
  getSupabaseJob,
  insertSupabaseSupercut,
  isSupabaseConfigured,
  readSupabaseArtistSettings,
  readSupabaseJobs,
  readSupabaseSupercuts,
  upsertSupabaseArtistSetting,
  upsertSupabaseJob,
} from "./supabase-store";

export function getStoreMode(): "supabase" | "local_sse" {
  return isSupabaseConfigured() ? "supabase" : "local_sse";
}

// Serialized in-process write queue so concurrent local store mutations never race
let storeWriteQueue: Promise<unknown> = Promise.resolve();
function withStoreLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = storeWriteQueue.then(fn, fn);
  storeWriteQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export async function listClipJobs(): Promise<ClipJob[]> {
  if (isSupabaseConfigured()) {
    try {
      const remote = await readSupabaseJobs();
      if (remote.length > 0) return remote;
    } catch {
      // Fallback to local runtime store if remote table not initialized yet
    }
  }
  return readLocalJobs();
}

export async function getClipJob(jobId: string): Promise<ClipJob | null> {
  if (isSupabaseConfigured()) {
    try {
      const remote = await getSupabaseJob(jobId);
      if (remote) return remote;
    } catch {
      // Fall through to local
    }
  }
  return getLocalJob(jobId);
}

export async function createClipJob(job: ClipJob): Promise<ClipJob> {
  const saved = await withStoreLock(() => upsertLocalJob(job));
  // Emit FIRST: gating the live UI behind the Supabase network hop reorders
  // concurrent events (stale overwrite in the UI) and freezes the live view
  // entirely when the remote store hangs.
  emitWarRoomEvent({ type: "job:insert", payload: saved });
  if (isSupabaseConfigured()) {
    try {
      await upsertSupabaseJob(saved);
    } catch {
      // Local write succeeded; continue resiliently
    }
  }
  return saved;
}

export async function updateClipJob(job: ClipJob): Promise<ClipJob> {
  const saved = await withStoreLock(() => upsertLocalJob(job));
  emitWarRoomEvent({ type: "job:update", payload: saved });
  if (isSupabaseConfigured()) {
    try {
      await upsertSupabaseJob(saved);
    } catch {
      // Local write succeeded
    }
  }
  return saved;
}

export async function listArtistSettings(): Promise<ArtistSetting[]> {
  if (isSupabaseConfigured()) {
    try {
      const remote = await readSupabaseArtistSettings();
      if (remote.length > 0) return remote;
    } catch {
      // Fall through
    }
  }
  return readLocalArtistSettings();
}

export async function isArtistManualReviewRequired(
  artist: string
): Promise<boolean> {
  const list = await listArtistSettings();
  const match = list.find(
    (a) => a.artist.toLowerCase() === artist.trim().toLowerCase()
  );
  return match?.manual_review_required ?? false;
}

export async function setArtistManualReview(
  artist: string,
  manualReviewRequired: boolean
): Promise<ArtistSetting> {
  const updated = await withStoreLock(() =>
    updateLocalArtistSetting(artist, manualReviewRequired)
  );
  emitWarRoomEvent({ type: "artist:update", payload: updated });
  if (isSupabaseConfigured()) {
    try {
      await upsertSupabaseArtistSetting(updated);
    } catch {
      // Local write succeeded
    }
  }
  return updated;
}

export async function listSupercuts(): Promise<SupercutRecord[]> {
  if (isSupabaseConfigured()) {
    try {
      const remote = await readSupabaseSupercuts();
      if (remote.length > 0) return remote;
    } catch {
      // Fall through
    }
  }
  return readLocalSupercuts();
}

export async function saveSupercut(
  record: SupercutRecord
): Promise<SupercutRecord> {
  const saved = await withStoreLock(() => insertLocalSupercut(record));
  emitWarRoomEvent({ type: "supercut:created", payload: saved });
  if (isSupabaseConfigured()) {
    try {
      await insertSupabaseSupercut(saved);
    } catch {
      // Local write succeeded
    }
  }
  return saved;
}
