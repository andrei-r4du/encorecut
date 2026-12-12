import { EventEmitter } from "node:events";
import type { ArtistSetting, ClipJob, SupercutRecord } from "@/lib/schema";

export type WarRoomEvent =
  | { type: "job:insert"; payload: ClipJob; timestamp: string }
  | { type: "job:update"; payload: ClipJob; timestamp: string }
  | { type: "artist:update"; payload: ArtistSetting; timestamp: string }
  | { type: "supercut:created"; payload: SupercutRecord; timestamp: string }
  | { type: "ping"; payload: { mode: string }; timestamp: string };

const globalForEvents = globalThis as unknown as {
  __encorecutEmitter?: EventEmitter;
};

function getEmitter(): EventEmitter {
  if (!globalForEvents.__encorecutEmitter) {
    const emitter = new EventEmitter();
    // One listener per open SSE stream (route caps streams at 250) plus in-process subscribers.
    emitter.setMaxListeners(400);
    globalForEvents.__encorecutEmitter = emitter;
  }
  return globalForEvents.__encorecutEmitter;
}

export function emitWarRoomEvent(
  event: Omit<WarRoomEvent, "timestamp">
): void {
  const fullEvent: WarRoomEvent = {
    ...event,
    timestamp: new Date().toISOString(),
  } as WarRoomEvent;
  getEmitter().emit("war-room", fullEvent);
}

export function subscribeWarRoomEvents(
  listener: (event: WarRoomEvent) => void
): () => void {
  const emitter = getEmitter();
  emitter.on("war-room", listener);
  return () => {
    emitter.off("war-room", listener);
  };
}
