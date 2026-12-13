import crypto from "node:crypto";
import type { LiveConcert, PovSummary } from "@/modules/live-concerts/types";
import {
  accentFor,
  haversineMeters,
  pickHottestPov,
} from "@/modules/live-concerts/shared";

/**
 * In-memory relay for fan POV lives. Each broadcaster pushes small JPEG frames;
 * only the latest frame is kept, and it is fanned out to MJPEG viewers. This works
 * through any network the web app itself works on (no WebRTC/TURN needed) and costs
 * the server almost nothing. State lives on globalThis so dev hot-reload keeps lives.
 */

const MAX_SESSIONS = 60;
const MAX_LISTENERS_PER_POV = 100;
export const MAX_FRAME_BYTES = 350_000;
const MIN_FRAME_INTERVAL_MS = 70;
/** A POV with no frame for this long is considered gone. */
const STALE_MS = 10_000;

function isValidJpeg(buf: Buffer): boolean {
  return buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

type FrameListener = (frame: Buffer | null) => void;

interface PovSession {
  id: string;
  token: string;
  concertId: string;
  label: string;
  startedAt: number;
  lastFrameAt: number;
  frame: Buffer | null;
  frameSeq: number;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  loudnessDb: number | null;
  distanceM: number | null;
  stage: { lat: number; lng: number } | null;
  listeners: Set<FrameListener>;
}

export interface FrameMeta {
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  loudnessDb?: number | null;
}

export class PovHubError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

function cleanText(input: unknown, max: number): string {
  return String(input ?? "")
    .replace(/[\u0000-\u001f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function finiteOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

export class PovHub {
  private sessions = new Map<string, PovSession>();
  private fanConcerts = new Map<string, LiveConcert>();
  private hottest = new Map<string, string | null>();

  /** Start a POV live. Unknown concerts become "fan live" concerts created on the fly. */
  start(input: {
    concertId?: string;
    concertTitle?: string;
    label?: string;
    knownConcertIds: Set<string>;
    stageFor?: (concertId: string) => { lat: number; lng: number } | undefined;
  }): { povId: string; token: string; concertId: string } {
    this.prune();
    if (this.sessions.size >= MAX_SESSIONS) {
      throw new PovHubError(503, "Too many live POVs right now — try again in a minute.");
    }

    let concertId = cleanText(input.concertId, 120);
    if (!concertId || (!input.knownConcertIds.has(concertId) && !this.fanConcerts.has(concertId))) {
      const title = cleanText(input.concertTitle, 70);
      if (!title) throw new PovHubError(400, "Pick a concert or type its name.");
      const slug =
        title
          .normalize("NFD")
          .replace(/[̀-ͯ]/g, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "concert";
      concertId = `fan_${slug}`;
      if (!this.fanConcerts.has(concertId)) {
        this.fanConcerts.set(concertId, {
          id: concertId,
          title,
          venue: "Fan live",
          scope: "local",
          source: "fan_live",
          startedAt: new Date().toISOString(),
          accent: accentFor(concertId),
          povCount: 0,
          hottestPovId: null,
        });
      }
    }

    const id = `pov_${crypto.randomBytes(5).toString("hex")}`;
    const now = Date.now();
    this.sessions.set(id, {
      id,
      token: crypto.randomBytes(16).toString("hex"),
      concertId,
      label: cleanText(input.label, 28) || `Fan ${id.slice(-4).toUpperCase()}`,
      startedAt: now,
      lastFrameAt: now,
      frame: null,
      frameSeq: 0,
      lat: null,
      lng: null,
      accuracyM: null,
      loudnessDb: null,
      distanceM: null,
      stage: input.stageFor?.(concertId) ?? null,
      listeners: new Set(),
    });
    const s = this.sessions.get(id)!;
    return { povId: id, token: s.token, concertId };
  }

  pushFrame(
    povId: string,
    token: string,
    frame: Buffer,
    meta: FrameMeta
  ): { viewers: number; hottest: boolean; distanceM: number | null } {
    const s = this.auth(povId, token);
    if (frame.byteLength === 0 || frame.byteLength > MAX_FRAME_BYTES) {
      throw new PovHubError(413, "Frame too large.");
    }
    if (!isValidJpeg(frame)) {
      throw new PovHubError(415, "Frame must be a valid JPEG image.");
    }
    const now = Date.now();

    const lat = finiteOrNull(meta.lat);
    const lng = finiteOrNull(meta.lng);
    if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      s.lat = lat;
      s.lng = lng;
      s.accuracyM = finiteOrNull(meta.accuracyM);
    }
    const db = finiteOrNull(meta.loudnessDb);
    if (db !== null) s.loudnessDb = Math.max(-100, Math.min(0, db));
    const stage = s.stage;
    s.distanceM =
      stage && s.lat !== null && s.lng !== null
        ? haversineMeters(stage, { lat: s.lat, lng: s.lng })
        : null;

    // Light rate limit: drop frames that arrive faster than ~14 fps, but keep the session alive.
    if (now - s.lastFrameAt >= MIN_FRAME_INTERVAL_MS || !s.frame) {
      s.frame = frame;
      s.frameSeq += 1;
      for (const fn of s.listeners) fn(frame);
    }
    s.lastFrameAt = now;

    this.recomputeHottest(s.concertId);
    return {
      viewers: s.listeners.size,
      hottest: this.hottest.get(s.concertId) === s.id,
      distanceM: s.distanceM,
    };
  }

  stop(povId: string, token: string): void {
    const s = this.auth(povId, token);
    this.end(s);
  }

  latestFrame(povId: string): { frame: Buffer; seq: number } | null {
    const s = this.sessions.get(povId);
    if (!s || !s.frame || this.isStale(s)) return null;
    return { frame: s.frame, seq: s.frameSeq };
  }

  /** Subscribe to frames; listener receives null when the POV ends. */
  subscribe(povId: string, fn: FrameListener): (() => void) | null {
    const s = this.sessions.get(povId);
    if (!s || this.isStale(s)) return null;
    if (s.listeners.size >= MAX_LISTENERS_PER_POV) return null;
    s.listeners.add(fn);
    return () => s.listeners.delete(fn);
  }

  /** Concert ids → live POV counts, plus fan-created concerts that are live right now. */
  snapshot(): { counts: Map<string, number>; fanConcerts: LiveConcert[] } {
    this.prune();
    const counts = new Map<string, number>();
    for (const s of this.sessions.values()) {
      if (!s.frame) continue;
      counts.set(s.concertId, (counts.get(s.concertId) ?? 0) + 1);
    }
    const fanConcerts = [...this.fanConcerts.values()].filter((c) => counts.has(c.id));
    return { counts, fanConcerts };
  }

  hottestFor(concertId: string): string | null {
    return this.hottest.get(concertId) ?? null;
  }

  fanConcert(concertId: string): LiveConcert | undefined {
    this.prune();
    return this.fanConcerts.get(concertId);
  }

  povsFor(concertId: string): PovSummary[] {
    this.prune();
    const hottest = this.hottest.get(concertId) ?? null;
    return [...this.sessions.values()]
      .filter((s) => s.concertId === concertId && s.frame)
      .map((s) => ({
        id: s.id,
        concertId: s.concertId,
        label: s.label,
        startedAt: s.startedAt,
        viewers: s.listeners.size,
        frameSeq: s.frameSeq,
        distanceM: s.distanceM === null ? null : Math.round(s.distanceM),
        loudnessDb: s.loudnessDb === null ? null : Math.round(s.loudnessDb),
        hottest: s.id === hottest,
      }))
      .sort(
        (a, b) =>
          Number(b.hottest) - Number(a.hottest) ||
          (a.distanceM ?? 1e9) - (b.distanceM ?? 1e9) ||
          a.startedAt - b.startedAt
      );
  }

  private recomputeHottest(concertId: string) {
    const signals = [...this.sessions.values()]
      .filter((s) => s.concertId === concertId && s.frame && !this.isStale(s))
      .map((s) => ({
        id: s.id,
        distanceM: s.distanceM,
        accuracyM: s.accuracyM,
        loudnessDb: s.loudnessDb,
      }));
    this.hottest.set(concertId, pickHottestPov(signals, this.hottest.get(concertId) ?? null));
  }

  /** Validates the POV token without touching the frame (lets the router reject early). */
  assertCanPush(povId: string, token: string): void {
    this.auth(povId, token);
  }

  private auth(povId: string, token: string): PovSession {
    const s = this.sessions.get(povId);
    if (!s) throw new PovHubError(404, "This live has ended.");
    const a = Buffer.from(s.token);
    const b = Buffer.from(String(token ?? ""));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new PovHubError(403, "Not your live.");
    }
    return s;
  }

  private isStale(s: PovSession) {
    return Date.now() - s.lastFrameAt > STALE_MS;
  }

  private end(s: PovSession) {
    for (const fn of s.listeners) fn(null);
    s.listeners.clear();
    this.sessions.delete(s.id);
    this.recomputeHottest(s.concertId);
    // A fan-created concert lives only as long as someone is streaming it.
    if (![...this.sessions.values()].some((x) => x.concertId === s.concertId)) {
      this.fanConcerts.delete(s.concertId);
      this.hottest.delete(s.concertId);
    }
  }

  private prune() {
    for (const s of this.sessions.values()) {
      if (this.isStale(s)) this.end(s);
    }
    for (const [id] of this.fanConcerts) {
      const stillLive = [...this.sessions.values()].some((s) => s.concertId === id);
      if (!stillLive) this.fanConcerts.delete(id);
    }
  }
}

const g = globalThis as unknown as { __encorecutPovHub?: PovHub };
export const povHub: PovHub = g.__encorecutPovHub ?? (g.__encorecutPovHub = new PovHub());
