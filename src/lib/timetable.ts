import fs from "node:fs";
import path from "node:path";
import type { DetectedSponsor, KineticCaption } from "./schema";

export interface StageDefinition {
  stage_qr: string;
  name: string;
  short_tag: string;
  location: string;
  dates: string;
  default_sponsors: string[];
}

export interface TimetableSlot {
  id: string;
  stage_qr: string;
  slot_time: string;
  artist: string;
  track_title: string;
  bpm: number;
  default_sync_offset_sec: number;
  manual_review_required: boolean;
  preview_filename: string;
  sample_raw_filename: string;
  sample_label: string;
  venue?: string;
  crop_x_ratio?: number;
  source_url?: string;
  stream_url: string;
  ticket_url: string;
  album_cover_xl?: string;
  album_cover_medium?: string;
  stage_sponsors: DetectedSponsor[];
  chorus_lyrics: KineticCaption[];
}

export interface StageTimetable {
  event_series: {
    name: string;
    dates: string;
    tickets_url: string;
  };
  stages: StageDefinition[];
  slots: TimetableSlot[];
}

const STAGE_ALIASES: Record<string, string> = {
  main_stage_beach_please: "main_stage",
  nibiru_arena: "arena_stage",
  essence_stage: "side_stage",
};

const SLOT_ALIASES: Record<string, string> = {
  slot_inna_nibiru: "slot_inna_arena",
  slot_lil_uzi_essence: "slot_lil_uzi_side",
};

let cachedTimetable: StageTimetable | null = null;

export function normalizeStageQr(stageQr: string): string {
  // Case/whitespace-insensitive: a QR payload of "MAIN_STAGE" or "Main Stage"
  // must not silently fall through to the first stage in the timetable.
  const clean = stageQr.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return STAGE_ALIASES[clean] ?? clean;
}

export function loadStageTimetable(): StageTimetable {
  if (cachedTimetable) return cachedTimetable;
  const timetablePath = path.join(process.cwd(), "data", "stage-timetable.json");
  const raw = fs.readFileSync(timetablePath, "utf-8");
  cachedTimetable = JSON.parse(raw) as StageTimetable;
  return cachedTimetable;
}

export function getStageByQr(stageQr: string): StageDefinition {
  const tt = loadStageTimetable();
  const normalized = normalizeStageQr(stageQr);
  return tt.stages.find((s) => s.stage_qr === normalized) ?? tt.stages[0];
}

export function getSlotByStageQr(stageQr: string): TimetableSlot {
  const tt = loadStageTimetable();
  const normalized = normalizeStageQr(stageQr);
  return tt.slots.find((s) => s.stage_qr === normalized) ?? tt.slots[0];
}

export function getSlotById(slotId: string): TimetableSlot | undefined {
  const tt = loadStageTimetable();
  const normalized = SLOT_ALIASES[slotId] ?? slotId;
  return tt.slots.find((s) => s.id === normalized);
}

export function getSlotByArtist(artist: string): TimetableSlot | undefined {
  const tt = loadStageTimetable();
  const needle = artist.trim().toLowerCase();
  return tt.slots.find((s) => s.artist.toLowerCase() === needle);
}

export function getSeededSampleSlots(): TimetableSlot[] {
  const tt = loadStageTimetable();
  const seen = new Set<string>();
  const unique: TimetableSlot[] = [];
  for (const slot of tt.slots) {
    if (!seen.has(slot.sample_raw_filename)) {
      seen.add(slot.sample_raw_filename);
      unique.push(slot);
    }
  }
  return unique;
}
