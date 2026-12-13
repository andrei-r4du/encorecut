import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  ArtistSettingSchema,
  ClipJobSchema,
  SupercutRecordSchema,
  type ArtistSetting,
  type ClipJob,
  type SupercutRecord,
} from "@/lib/schema";
import { loadStageTimetable } from "@/lib/timetable";

const RUNTIME_DIR = path.join(process.cwd(), "data", "runtime");
const JOBS_FILE = path.join(RUNTIME_DIR, "jobs.json");
const ARTISTS_FILE = path.join(RUNTIME_DIR, "artist-settings.json");
const SUPERCUTS_FILE = path.join(RUNTIME_DIR, "supercuts.json");
const MAX_ARTIST_SETTINGS = 200;
const DANGEROUS_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function parseJsonSafeNoProto(content: string): unknown {
  return JSON.parse(content, (key, val) => {
    if (DANGEROUS_JSON_KEYS.has(key)) return undefined;
    return val;
  });
}

function ensureRuntimeDir(): void {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureRuntimeDir();
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), "utf-8");
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpFile, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (
          (code === "EPERM" || code === "EBUSY" || code === "EACCES") &&
          attempt < 4
        ) {
          const until = Date.now() + 15 * (attempt + 1);
          while (Date.now() < until) {
            // brief synchronous retry backoff for Windows file handle release
          }
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function readJsonSafe<T extends unknown[]>(filePath: string, fallback: T): T {
  let content: string;
  try {
    content = fs.readFileSync(filePath, "utf-8");
  } catch {
    return fallback; // missing or unreadable
  }
  try {
    const parsed: unknown = parseJsonSafeNoProto(content);
    if (Array.isArray(parsed)) return parsed as T;
  } catch {
    // fall through
  }
  // Corrupt or unexpected content: keep a copy before the next write replaces it, instead
  // of silently overwriting every stored job/supercut with an empty list.
  try {
    fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    console.error(`[local-store] ${path.basename(filePath)} was unreadable; moved aside.`);
  } catch {
    // ignore
  }
  return fallback;
}

export function readLocalJobs(): ClipJob[] {
  const raw = readJsonSafe<unknown[]>(JOBS_FILE, []);
  const parsed: ClipJob[] = [];
  for (const item of raw) {
    const res = ClipJobSchema.safeParse(item);
    if (res.success) parsed.push(res.data);
  }
  return parsed.sort((a, b) => {
    const ta = a.meta?.created_at ?? "";
    const tb = b.meta?.created_at ?? "";
    return tb.localeCompare(ta);
  });
}

export function getLocalJob(jobId: string): ClipJob | null {
  return readLocalJobs().find((j) => j.job_id === jobId) ?? null;
}

export function upsertLocalJob(job: ClipJob): ClipJob {
  const validated = ClipJobSchema.parse(job);
  const existing = readLocalJobs();
  const idx = existing.findIndex((j) => j.job_id === validated.job_id);
  if (idx >= 0) {
    existing[idx] = validated;
  } else {
    existing.unshift(validated);
  }
  writeJsonAtomic(JOBS_FILE, existing);
  return validated;
}

export function readLocalArtistSettings(): ArtistSetting[] {
  const tt = loadStageTimetable();
  const defaults: ArtistSetting[] = tt.slots.map((slot) => ({
    artist: slot.artist,
    manual_review_required: slot.manual_review_required,
    default_stage_qr: slot.stage_qr,
    updated_at: "2027-07-07T00:00:00.000Z",
  }));

  const stored = readJsonSafe<unknown[]>(ARTISTS_FILE, []);
  if (stored.length === 0) {
    writeJsonAtomic(ARTISTS_FILE, defaults);
    return defaults;
  }

  const parsed: ArtistSetting[] = [];
  for (const item of stored) {
    const res = ArtistSettingSchema.safeParse(item);
    if (res.success) parsed.push(res.data);
  }

  // Ensure any new artists from timetable are present
  for (const def of defaults) {
    if (!parsed.some((p) => p.artist.toLowerCase() === def.artist.toLowerCase())) {
      parsed.push(def);
    }
  }
  return parsed;
}

export function updateLocalArtistSetting(
  artist: string,
  manualReviewRequired: boolean
): ArtistSetting {
  const cleanArtist = artist.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleanArtist || cleanArtist.length > 80) {
    throw new Error("Artist name must be between 1 and 80 characters.");
  }
  const list = readLocalArtistSettings();
  const now = new Date().toISOString();
  const idx = list.findIndex(
    (a) => a.artist.toLowerCase() === cleanArtist.toLowerCase()
  );
  let updated: ArtistSetting;
  if (idx >= 0) {
    updated = {
      ...list[idx],
      manual_review_required: manualReviewRequired,
      updated_at: now,
    };
    list[idx] = updated;
  } else {
    if (list.length >= MAX_ARTIST_SETTINGS) {
      throw new Error("Maximum artist settings capacity reached.");
    }
    updated = {
      artist: cleanArtist,
      manual_review_required: manualReviewRequired,
      default_stage_qr: "main_stage",
      updated_at: now,
    };
    list.push(updated);
  }
  writeJsonAtomic(ARTISTS_FILE, list);
  return updated;
}

export function readLocalSupercuts(): SupercutRecord[] {
  const raw = readJsonSafe<unknown[]>(SUPERCUTS_FILE, []);
  const parsed: SupercutRecord[] = [];
  for (const item of raw) {
    const res = SupercutRecordSchema.safeParse(item);
    if (res.success) parsed.push(res.data);
  }
  return parsed.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function insertLocalSupercut(record: SupercutRecord): SupercutRecord {
  const validated = SupercutRecordSchema.parse(record);
  const list = readLocalSupercuts();
  list.unshift(validated);
  writeJsonAtomic(SUPERCUTS_FILE, list);
  return validated;
}
