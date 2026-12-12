"use client";

import { useSyncExternalStore } from "react";
import type { CatalogResponse, LiveConcert } from "@/modules/live-concerts/types";

/**
 * One shared, lazily-polled catalog for the 3D planets, the dock button and the /live page.
 * Polls only while something is subscribed and the tab is visible.
 */

const API = "/api/live-concerts";
const POLL_MS = 20_000;

export const OPEN_CONCERT_EVENT = "encorecut:live-concert-open";
export const GO_LIVE_EVENT = "encorecut:live-concert-go-live";

export interface CatalogState {
  concerts: LiveConcert[];
  sources: CatalogResponse["sources"] | null;
  loaded: boolean;
  error: boolean;
}

let state: CatalogState = { concerts: [], sources: null, loaded: false, error: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<void> | null = null;

function emit() {
  for (const l of listeners) l();
}

export function refreshCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = fetch(API, { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<CatalogResponse>) : Promise.reject()))
    .then((data) => {
      state = { concerts: data.concerts, sources: data.sources, loaded: true, error: false };
    })
    .catch(() => {
      state = { ...state, loaded: true, error: true };
    })
    .finally(() => {
      inflight = null;
      emit();
    });
  return inflight;
}

function schedule() {
  if (timer) clearTimeout(timer);
  if (listeners.size === 0) return;
  timer = setTimeout(async () => {
    if (document.visibilityState === "visible") await refreshCatalog();
    schedule();
  }, POLL_MS);
}

function onVisible() {
  if (document.visibilityState === "visible" && listeners.size > 0) void refreshCatalog();
}

export function subscribeCatalog(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", onVisible);
    if (!state.loaded) void refreshCatalog();
    schedule();
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", onVisible);
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

export function getCatalog(): CatalogState {
  return state;
}

const SERVER_STATE: CatalogState = { concerts: [], sources: null, loaded: false, error: false };

export function useCatalog(): CatalogState {
  return useSyncExternalStore(subscribeCatalog, getCatalog, () => SERVER_STATE);
}

export function openConcert(concertId: string) {
  window.dispatchEvent(new CustomEvent(OPEN_CONCERT_EVENT, { detail: { concertId } }));
}

export function startGoLive(target: { concertId?: string; concertTitle?: string; title?: string }) {
  window.dispatchEvent(new CustomEvent(GO_LIVE_EVENT, { detail: target }));
}

export const liveApi = {
  base: API,
  concert: (id: string) => `${API}/concert/${encodeURIComponent(id)}`,
  povStream: (id: string) => `${API}/pov/${encodeURIComponent(id)}/stream`,
  povFrame: (id: string) => `${API}/pov/${encodeURIComponent(id)}/frame`,
  pov: (id?: string) => (id ? `${API}/pov/${encodeURIComponent(id)}` : `${API}/pov`),
};

/** In-app live browser. `pov` opens that concert straight on a specific POV. */
export function liveWatchUrl(concertId?: string, pov?: string): string {
  const q = new URLSearchParams();
  if (concertId) q.set("c", concertId);
  if (pov) q.set("pov", pov);
  const qs = q.toString();
  return qs ? `/live/watch?${qs}` : "/live/watch";
}

export const SOURCE_LABEL: Record<LiveConcert["source"], string> = {
  ticketmaster: "Ticketmaster",
  youtube: "YouTube Live",
  recording: "Concert recording",
  fan_live: "Fan Live",
  demo: "Demo Feed",
};
