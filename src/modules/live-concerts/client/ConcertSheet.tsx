"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Eye, Radio, X } from "lucide-react";
import type { ConcertDetail, LiveConcert, PovSummary } from "@/modules/live-concerts/types";
import { formatDistance } from "@/modules/live-concerts/shared";
import { SOURCE_LABEL, liveApi } from "@/modules/live-concerts/client/store";
import { PovView } from "@/modules/live-concerts/client/PovView";

const POLL_MS = 4000;

function StagePlayer({ concert }: { concert: LiveConcert }) {
  const s = concert.stream;
  if (!s) return null;
  if (s.kind === "youtube") {
    return (
      <iframe
        title={concert.title}
        src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(s.videoId)}?autoplay=1&mute=1&playsinline=1&rel=0&modestbranding=1`}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        className="h-full w-full border-0"
      />
    );
  }
  return (
    <video
      src={s.url}
      autoPlay
      muted
      loop
      playsInline
      controls
      preload="metadata"
      className="h-full w-full bg-black object-contain"
    />
  );
}

function Chip({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "hot" | "live" }) {
  const cls =
    tone === "hot"
      ? "bg-[#FF4D1C] text-[#07070A]"
      : tone === "live"
        ? "bg-[#FF2A85] text-[#07070A]"
        : "border border-white/15 bg-black/40 text-[#D1D5DB]";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase ${cls}`}>
      {children}
    </span>
  );
}

/** Concert viewer: official feed and/or fan POVs, with the auto-detected HOTTEST POV. */
export function ConcertSheet({
  concertId,
  onClose,
  onGoLive,
}: {
  concertId: string;
  onClose: () => void;
  onGoLive: (concert: LiveConcert) => void;
}) {
  const [detail, setDetail] = useState<ConcertDetail | null>(null);
  const [gone, setGone] = useState(false);
  const [pick, setPick] = useState<string | null>(null); // "stream" | povId
  const [hotBanner, setHotBanner] = useState<PovSummary | null>(null);
  const lastHot = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(liveApi.concert(concertId), { cache: "no-store" });
        if (!alive) return;
        if (res.status === 404) return setGone(true);
        if (res.ok) setDetail((await res.json()) as ConcertDetail);
      } catch {
        // keep last state
      }
    };
    void load();
    const id = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [concertId]);

  // Announce a new HOTTEST POV with a short banner ("sometimes it appears").
  useEffect(() => {
    const hot = detail?.povs.find((p) => p.hottest) ?? null;
    if (hot && hot.id !== lastHot.current) setHotBanner(hot);
    lastHot.current = hot?.id ?? null;
  }, [detail]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const povs = detail?.povs ?? [];
  const featured = useMemo(() => {
    if (pick === "stream" && detail?.stream) return "stream";
    if (pick && povs.some((p) => p.id === pick)) return pick;
    const hot = povs.find((p) => p.hottest);
    if (hot) return hot.id;
    if (detail?.stream) return "stream";
    return povs[0]?.id ?? null;
  }, [pick, povs, detail?.stream]);
  const featuredPov = povs.find((p) => p.id === featured) ?? null;

  const where = [detail?.venue, detail?.city].filter(Boolean).join(" · ");

  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Live concert" data-covers-scene="mobile">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="lc-fade-in absolute inset-0 bg-black/55 backdrop-blur-[2px] cursor-default"
      />
      <section className="glass-modal lc-sheet-in absolute inset-x-0 bottom-0 flex max-h-[90dvh] flex-col overflow-hidden rounded-t-[26px] md:top-3 md:right-3 md:bottom-3 md:left-auto md:max-h-none md:w-[min(520px,46vw)] md:rounded-[26px]">
        {/* Header */}
        <header className="flex items-start gap-3 px-4 pt-3 pb-3 md:px-5 md:pt-4">
          <div className="mx-auto mb-1 h-1 w-10 shrink-0 rounded-full bg-white/20 md:hidden absolute left-1/2 top-1.5 -translate-x-1/2" />
          <div className="min-w-0 flex-1 pt-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone="live">
                <span className="lc-dot h-1.5 w-1.5 rounded-full bg-[#07070A]" /> Live
              </Chip>
              {detail && <Chip>{detail.scope === "local" ? "Local" : "International"}</Chip>}
              {detail && <Chip>{SOURCE_LABEL[detail.source]}</Chip>}
            </div>
            <h2 className="mt-1.5 truncate text-lg font-bold text-[#F7F7F2] md:text-xl">
              {detail?.title ?? (gone ? "Concert ended" : "Loading…")}
            </h2>
            {where && (
              <div className="truncate font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                {where}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/40 text-[#D1D5DB] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 md:px-5 md:pb-5">
          {/* Stage */}
          <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black">
            {gone ? (
              <div className="flex h-full items-center justify-center p-6 text-center text-sm text-[#9CA3AF]">
                This concert is no longer live.
              </div>
            ) : featured === "stream" && detail ? (
              <StagePlayer concert={detail} />
            ) : featuredPov ? (
              <PovView povId={featuredPov.id} mode="live" alt={`${featuredPov.label} POV`} className="h-full w-full" />
            ) : (
              <div className="relative flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                {detail?.imageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={detail.imageUrl} alt="" onError={(e) => (e.currentTarget.style.display = "none")} className="absolute inset-0 h-full w-full object-cover opacity-30" />
                )}
                <Radio className="relative h-6 w-6 text-[#FF2A85]" />
                <div className="relative text-sm font-semibold text-[#F7F7F2]">No live feed yet</div>
                <div className="relative font-mono-tech text-[10px] tracking-[0.14em] uppercase text-[#9CA3AF]">
                  Be the first POV from the crowd
                </div>
              </div>
            )}

            {featuredPov && (
              <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1.5">
                {featuredPov.hottest && <Chip tone="hot">🔥 Hottest POV</Chip>}
                <Chip>{featuredPov.label}</Chip>
                {formatDistance(featuredPov.distanceM) && (
                  <Chip>{formatDistance(featuredPov.distanceM)} from stage</Chip>
                )}
              </div>
            )}
            {featured === "stream" && detail?.demo && (
              <div className="pointer-events-none absolute left-2 top-2">
                <Chip>Demo feed</Chip>
              </div>
            )}

            {hotBanner && (
              <div
                key={hotBanner.id}
                onAnimationEnd={() => setHotBanner(null)}
                className="lc-hot pointer-events-none absolute bottom-3 left-1/2 max-w-[92%] truncate whitespace-nowrap rounded-full bg-[#FF4D1C] px-3 py-1.5 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase text-[#07070A] shadow-[0_10px_30px_-8px_rgba(255,77,28,0.8)]"
              >
                🔥 Hottest POV · {hotBanner.label}
                {formatDistance(hotBanner.distanceM) ? ` · ${formatDistance(hotBanner.distanceM)}` : ""}
              </div>
            )}
          </div>

          {/* POV strip */}
          {povs.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 flex items-center justify-between font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#9CA3AF]">
                <span>Crowd POVs · {povs.length}</span>
                <span className="inline-flex items-center gap-1">
                  <Eye className="h-3 w-3" />
                  {povs.reduce((n, p) => n + p.viewers, 0)}
                </span>
              </div>
              <div className="no-scrollbar -mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1">
                {detail?.stream && (
                  <button
                    type="button"
                    onClick={() => setPick("stream")}
                    className={`relative h-[74px] w-[110px] shrink-0 snap-start overflow-hidden rounded-xl border bg-black text-left cursor-pointer ${featured === "stream" ? "border-[#D9FF00]" : "border-white/12"}`}
                  >
                    {detail.imageUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={detail.imageUrl} alt="" onError={(e) => (e.currentTarget.style.display = "none")} className="absolute inset-0 h-full w-full object-cover opacity-60" />
                    )}
                    <span className="absolute bottom-1 left-1.5 font-mono-tech text-[9px] font-bold tracking-[0.12em] uppercase text-white">
                      Stage feed
                    </span>
                  </button>
                )}
                {povs.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPick(p.id)}
                    className={`relative h-[74px] w-[110px] shrink-0 snap-start overflow-hidden rounded-xl border bg-black cursor-pointer ${featured === p.id ? "border-[#D9FF00]" : p.hottest ? "border-[#FF4D1C]" : "border-white/12"}`}
                  >
                    {featured === p.id ? (
                      <div className="flex h-full items-center justify-center font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase text-[#D9FF00]">
                        Watching
                      </div>
                    ) : (
                      <PovView povId={p.id} mode="thumb" alt={`${p.label} POV`} className="h-full w-full object-cover" />
                    )}
                    {p.hottest && (
                      <span className="absolute left-1 top-1 rounded-full bg-[#FF4D1C] px-1.5 font-mono-tech text-[8px] font-bold uppercase text-[#07070A]">
                        🔥 Hot
                      </span>
                    )}
                    <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/90 to-transparent px-1.5 pt-3 pb-1 text-left font-mono-tech text-[9px] font-bold uppercase text-white">
                      {p.label}
                      {formatDistance(p.distanceM) ? ` · ${formatDistance(p.distanceM)}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Actions — two buttons only */}
          {detail && !gone && (
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => onGoLive(detail)}
                className="liquid-cta inline-flex flex-1 items-center justify-center gap-2 rounded-full px-5 py-3 text-[11px] font-bold tracking-[0.16em] uppercase cursor-pointer"
              >
                <span className="h-2 w-2 rounded-full bg-[#FF2A85]" />
                Go live here
              </button>
              {detail.eventUrl && (
                <a
                  href={detail.eventUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="glass-pill inline-flex items-center gap-1.5 rounded-full px-4 py-3 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#F7F7F2] hover:border-[#00E5FF]/70"
                >
                  {detail.source === "youtube" ? "YouTube" : "Event"}
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          )}
          {detail && !gone && (
            <p className="mt-2.5 text-center font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#636878]">
              Closest fan to the stage is crowned 🔥 Hottest POV automatically
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
