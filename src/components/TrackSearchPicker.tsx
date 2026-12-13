"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Music, Search, X } from "lucide-react";
import { sanitizeMediaUrl } from "@/components/security/sanitize";

export interface SelectedCatalogTrack {
  id: string;
  artist: string;
  track_title: string;
  album_title?: string;
  preview_url: string;
  album_cover_medium?: string;
  album_cover_xl?: string;
  stream_url?: string;
  source: "deezer_live" | "local_timetable";
}

interface TrackSearchPickerProps {
  selectedTrack: SelectedCatalogTrack | null;
  onSelect: (track: SelectedCatalogTrack | null) => void;
  placeholder?: string;
  compact?: boolean;
  hideSelectedBanner?: boolean;
}

export function TrackSearchPicker({
  selectedTrack,
  onSelect,
  placeholder = "Search any song or artist (e.g. The Weeknd - Blinding Lights)...",
  compact = false,
  hideSelectedBanner = false,
}: TrackSearchPickerProps) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SelectedCatalogTrack[]>([]);
  const [resultSource, setResultSource] = useState<
    "deezer_live" | "local_fallback" | null
  >(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const clearResults = () => {
    abortRef.current?.abort();
    setResults([]);
    setResultSource(null);
    setHasSearched(false);
    setError(null);
    setSearching(false);
  };

  const runSearch = async (rawQuery?: string) => {
    const q = (rawQuery ?? query).trim();
    if (!q) {
      clearResults();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSearching(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/tracks/search?q=${encodeURIComponent(q)}&limit=6`,
        { signal: controller.signal }
      );
      if (!res.ok) throw new Error("Catalog search failed.");
      const data = (await res.json()) as {
        tracks?: SelectedCatalogTrack[];
        source?: "deezer_live" | "local_fallback";
      };
      if (controller.signal.aborted) return;
      setResults(data.tracks ?? []);
      setResultSource(data.source ?? null);
      setHasSearched(true);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setError("Could not search catalog right now. Try again in a moment.");
      setResults([]);
      setHasSearched(false);
    } finally {
      if (!controller.signal.aborted) {
        setSearching(false);
      }
    }
  };

  return (
    <div className="space-y-2.5">
      {/* Selected Override Pill */}
      {selectedTrack && !hideSelectedBanner && (
        <div className="flex items-center justify-between gap-2.5 rounded-2xl border border-[#D9FF00]/55 bg-[#D9FF00]/10 px-3.5 py-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {sanitizeMediaUrl(selectedTrack.album_cover_medium) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={sanitizeMediaUrl(selectedTrack.album_cover_medium)!}
                alt={`${selectedTrack.artist} — ${selectedTrack.track_title}`}
                className="h-8 w-8 shrink-0 rounded-lg border border-white/15 object-cover"
                loading="lazy"
                decoding="async"
              />
            ) : (
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-[#7DD3FC]">
                <Music className="h-4 w-4" />
              </div>
            )}
            <div className="min-w-0">
              <div className="truncate text-xs font-bold text-[#F7F8FC]">
                {selectedTrack.artist} — {selectedTrack.track_title}
              </div>
              <div className="text-[10px] font-semibold text-[#D9FF00]">
                {selectedTrack.source === "deezer_live"
                  ? "Live 30s Studio Preview Ready"
                  : "Local Stage Preview"}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onSelect(null)}
            className="glass-pill inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[#98A2B3] hover:text-white cursor-pointer"
            aria-label="Clear selected song"
          >
            <X className="pointer-events-none h-3 w-3" />
            <span>Auto</span>
          </button>
        </div>
      )}

      {/* Search Bar */}
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-3.5 w-3.5 -translate-y-1/2 text-[#667085]" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              const next = e.target.value;
              setQuery(next);
              if (!next.trim()) {
                clearResults();
              } else if (error) {
                setError(null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void runSearch();
              } else if (e.key === "Escape" && (results.length > 0 || query)) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
                clearResults();
              }
            }}
            placeholder={placeholder}
            aria-label="Search any song or artist"
            className={`w-full rounded-full border border-white/12 bg-black/40 pl-9 text-[#F7F8FC] placeholder-[#667085] focus:border-[#7DD3FC] focus:outline-none ${
              query ? "pr-8" : "pr-3"
            } ${
              compact
                ? "py-1.5 text-[16px] sm:text-xs"
                : "py-2 text-[16px] sm:text-xs"
            }`}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                clearResults();
              }}
              aria-label="Clear search query"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-0.5 text-[#98A2B3] hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={searching || !query.trim()}
          onClick={() => void runSearch()}
          className="glass-pill inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold text-[#F7F8FC] hover:bg-white hover:text-[#07090E] disabled:opacity-45 transition-colors cursor-pointer"
        >
          {searching ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          <span>{searching ? "Searching" : "Search"}</span>
        </button>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#FB7185]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void runSearch()}
            className="shrink-0 font-mono-tech text-[10px] font-bold uppercase text-[#D9FF00] hover:underline cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Results List */}
      {results.length > 0 && (
        <div className="rounded-2xl border border-white/10 bg-black/55 p-2">
          <div className="mb-1.5 flex items-center justify-between px-2 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase text-[#98A2B3]">
            <span>
              {results.length} {results.length === 1 ? "Match" : "Matches"} ·{" "}
              {resultSource === "deezer_live"
                ? "Deezer 30s Studio Previews"
                : "Stage Catalog"}
            </span>
            <button
              type="button"
              onClick={clearResults}
              className="text-[#98A2B3] hover:text-white cursor-pointer"
            >
              Close
            </button>
          </div>
          <div className="max-h-52 space-y-1.5 overflow-y-auto">
            {results.map((track) => {
              const active = selectedTrack?.id === track.id;
              return (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => {
                    // Kill any in-flight search so its late response can't
                    // re-open the stale results panel under the picked track.
                    abortRef.current?.abort();
                    onSelect(track);
                    setResults([]);
                    setHasSearched(false);
                    setError(null);
                  }}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                    active
                      ? "bg-[#7DD3FC]/15 text-white"
                      : "hover:bg-white/[0.07] text-[#F7F8FC]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {sanitizeMediaUrl(track.album_cover_medium) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={sanitizeMediaUrl(track.album_cover_medium)!}
                        alt={`${track.artist} — ${track.track_title}`}
                        className="h-9 w-9 shrink-0 rounded-lg border border-white/10 object-cover"
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/8 text-[#7DD3FC]">
                        <Music className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#F7F8FC]">
                        {track.track_title}
                      </div>
                      <div className="truncate text-[11px] text-[#98A2B3]">
                        {track.artist}
                        {track.album_title ? ` • ${track.album_title}` : ""}
                      </div>
                    </div>
                  </div>
                  <span className="glass-pill inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold text-[#7DD3FC]">
                    {active ? (
                      <>
                        <Check className="h-3 w-3" /> Selected
                      </>
                    ) : (
                      "Select"
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {hasSearched && !searching && results.length === 0 && !error && (
        <p className="text-[11px] text-[#98A2B3]">
          No matching 30s studio previews found for &ldquo;{query.trim()}&rdquo;.
          Try another artist or song title.
        </p>
      )}
    </div>
  );
}
