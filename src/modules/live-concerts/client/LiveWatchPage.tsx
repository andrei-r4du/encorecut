"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Eye, Pause, Play, Radio, Users, X } from "lucide-react";
import type { ConcertDetail, LiveConcert } from "@/modules/live-concerts/types";
import { formatDistance } from "@/modules/live-concerts/shared";
import {
  SOURCE_LABEL,
  liveApi,
  liveWatchUrl,
  useCatalog,
} from "@/modules/live-concerts/client/store";
import { PovView } from "@/modules/live-concerts/client/PovView";
import { Chip, HottestPovButton, LivePoster, LiveStatusChip, sourceLinkLabel } from "@/modules/live-concerts/client/live-ui";
import {
  sanitizeExternalUrl,
  sanitizeIdParam,
  sanitizeMediaUrl,
  sanitizeYouTubeVideoId,
} from "@/components/security/sanitize";

/** How long each live stays on screen while the browser auto-scrolls. */
const AUTO_MS = 6000;
const DETAIL_POLL_MS = 4000;
/** `?pov=stage` opens a concert straight on its stage feed. */
const STAGE = "stage";

function StagePlayer({ concert }: { concert: LiveConcert }) {
  const s = concert.stream;
  if (!s) return null;
  if (s.kind === "youtube") {
    const safeVideoId = sanitizeYouTubeVideoId(s.videoId);
    if (!safeVideoId) return null;
    return (
      <iframe
        title={concert.title}
        src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(safeVideoId)}?autoplay=1&mute=1&playsinline=1&rel=0&modestbranding=1`}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        className="h-full w-full border-0"
      />
    );
  }
  const safeVideoUrl = sanitizeMediaUrl(s.url);
  if (!safeVideoUrl) return null;
  return (
    <video
      src={safeVideoUrl}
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

/* ------------------------------------------------------------------ browse */

function LiveSlide({
  concert,
  active,
  onEnter,
}: {
  concert: LiveConcert;
  active: boolean;
  onEnter: (pov?: string) => void;
}) {
  const where = [concert.venue, concert.city].filter(Boolean).join(" · ");
  // Only the slide on screen plays a muted preview; the rest are just pictures.
  const preview =
    active && concert.stream?.kind === "video"
      ? sanitizeMediaUrl(concert.stream.url)
      : null;
  const safeEventUrl = sanitizeExternalUrl(concert.eventUrl);
  return (
    <section
      data-live-id={concert.id}
      className="relative h-[100dvh] w-full shrink-0 snap-start snap-always overflow-hidden bg-black"
    >
      <button
        type="button"
        onClick={() => onEnter()}
        aria-label={`Enter ${concert.title} live`}
        className="absolute inset-0 cursor-pointer"
      >
        <LivePoster concert={concert} dim={0.3} className="absolute inset-0 h-full w-full" />
        {preview && (
          <video
            key={preview}
            src={preview}
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            className="absolute inset-0 h-full w-full bg-black object-contain opacity-75"
          />
        )}
        <span className="absolute inset-0 bg-gradient-to-t from-black via-black/25 to-black/50" />
      </button>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 mx-auto w-full max-w-xl px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="flex flex-wrap items-center gap-1.5">
          <LiveStatusChip concert={concert} />
          <Chip>{concert.scope === "local" ? "Local" : "International"}</Chip>
          <Chip>{SOURCE_LABEL[concert.source]}</Chip>
          {concert.povCount > 0 && (
            <Chip>
              <Users className="h-2.5 w-2.5" /> {concert.povCount} POV
            </Chip>
          )}
        </div>
        <h2 className="mt-2 text-3xl font-bold leading-tight text-[#F7F7F2] md:text-4xl">{concert.title}</h2>
        {where && (
          <div className="mt-1 font-mono-tech text-[11px] tracking-[0.16em] uppercase text-[#C4C8D2]">{where}</div>
        )}

        <div className="pointer-events-auto mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onEnter()}
            className="liquid-cta inline-flex flex-1 items-center justify-center gap-2 rounded-full px-5 py-3.5 text-[12px] font-bold tracking-[0.16em] uppercase cursor-pointer"
          >
            <Play className="h-4 w-4 fill-current" /> Enter live
          </button>
          {safeEventUrl && (
            <a
              href={safeEventUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="glass-pill inline-flex items-center gap-1.5 rounded-full px-4 py-3.5 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#F7F7F2]"
            >
              {sourceLinkLabel(concert.source)}
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
        {concert.hottestPovId && (
          <div className="pointer-events-auto mt-2.5">
            <HottestPovButton
              pov={{ id: concert.hottestPovId }}
              onClick={() => onEnter(concert.hottestPovId!)}
              className="w-full"
            />
          </div>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------- room */

/** One live, full screen: stage feed or a crowd POV, plus the gold HOTTEST POV shortcut. */
function LiveRoom({
  concertId,
  initialPov,
  fallback,
  onExit,
}: {
  concertId: string;
  initialPov: string | null;
  fallback: LiveConcert | null;
  onExit: () => void;
}) {
  const [detail, setDetail] = useState<ConcertDetail | null>(null);
  const [gone, setGone] = useState(false);
  const [pick, setPick] = useState<string | null>(initialPov);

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
    const id = setInterval(load, DETAIL_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [concertId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onExit();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onExit]);

  const concert: LiveConcert | null = detail ?? fallback;
  const povs = useMemo(() => detail?.povs ?? [], [detail]);
  const hottest = povs.find((p) => p.hottest) ?? null;

  // What's on the big screen: the explicit pick if it's still live, else the stage
  // feed, else the hottest POV, else any POV.
  const featured = useMemo(() => {
    if (pick === STAGE && concert?.stream) return STAGE;
    if (pick && pick !== STAGE && povs.some((p) => p.id === pick)) return pick;
    if (concert?.stream) return STAGE;
    return hottest?.id ?? povs[0]?.id ?? null;
  }, [pick, povs, concert?.stream, hottest]);
  const featuredPov = povs.find((p) => p.id === featured) ?? null;
  const where = [concert?.venue, concert?.city].filter(Boolean).join(" · ");
  const viewers = povs.reduce((n, p) => n + p.viewers, 0);
  const safeRoomEventUrl = sanitizeExternalUrl(concert?.eventUrl);

  return (
    <div
      className="lc-fade-in fixed inset-0 z-[40] flex flex-col bg-[#05060B] text-[#F7F7F2]"
      role="dialog"
      aria-modal="true"
      aria-label={concert ? `${concert.title} live` : "Live"}
    >
      {/* Top bar */}
      <header className="flex items-center gap-3 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 md:px-6">
        <button
          type="button"
          onClick={onExit}
          aria-label="Back to all lives"
          className="glass-pill flex h-10 w-10 shrink-0 items-center justify-center rounded-full cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <LiveStatusChip concert={concert} />
            {viewers > 0 && (
              <Chip>
                <Eye className="h-2.5 w-2.5" /> {viewers}
              </Chip>
            )}
          </div>
          <h1 className="mt-0.5 truncate text-base font-bold md:text-lg">
            {concert?.title ?? (gone ? "Concert ended" : "Loading…")}
          </h1>
          {where && (
            <div className="truncate font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#9CA3AF]">{where}</div>
          )}
        </div>
        {concert && safeRoomEventUrl && (
          <a
            href={safeRoomEventUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="glass-pill inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-2.5 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase"
          >
            {sourceLinkLabel(concert.source)}
            <ArrowUpRight className="h-3 w-3" />
          </a>
        )}
      </header>

      {/* Player */}
      <div className="relative mx-auto min-h-0 w-full max-w-5xl flex-1 overflow-hidden bg-black md:rounded-2xl">
        {gone ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="text-sm text-[#9CA3AF]">This concert is no longer live.</div>
            <button type="button" onClick={onExit} className="liquid-cta rounded-full px-5 py-2.5 text-[11px] font-bold tracking-[0.16em] uppercase cursor-pointer">
              Back to lives
            </button>
          </div>
        ) : featured === STAGE && concert ? (
          <StagePlayer concert={concert} />
        ) : featuredPov ? (
          <PovView povId={featuredPov.id} mode="live" alt={`${featuredPov.label} POV`} className="h-full w-full" />
        ) : concert ? (
          <div className="relative h-full w-full">
            <LivePoster concert={concert} dim={0.55} className="absolute inset-0 h-full w-full" />
            <div className="relative flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
              <Radio className="h-6 w-6 text-[#FF2A85]" />
              <div className="text-sm font-semibold">No live feed yet</div>
              <div className="font-mono-tech text-[10px] tracking-[0.14em] uppercase text-[#9CA3AF]">
                Waiting for the first crowd POV
              </div>
            </div>
          </div>
        ) : null}

        {featuredPov && (
          <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1.5">
            {featuredPov.hottest && <Chip tone="hot">🔥 Hottest POV</Chip>}
            <Chip>{featuredPov.label}</Chip>
            {formatDistance(featuredPov.distanceM) && <Chip>{formatDistance(featuredPov.distanceM)} from stage</Chip>}
          </div>
        )}
        {featured === STAGE && concert?.demo && (
          <div className="pointer-events-none absolute left-2 top-2">
            <Chip>Demo feed</Chip>
          </div>
        )}
      </div>

      {/* Feeds strip + gold HOTTEST POV */}
      <footer className="mx-auto w-full max-w-5xl px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
        {(povs.length > 0 || concert?.stream) && !gone && (
          <div className="no-scrollbar -mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1">
            {concert?.stream && (
              <button
                type="button"
                onClick={() => setPick(STAGE)}
                className={`relative h-[64px] w-[96px] shrink-0 snap-start overflow-hidden rounded-xl border bg-black text-left cursor-pointer ${featured === STAGE ? "border-[#D9FF00]" : "border-white/12"}`}
              >
                <LivePoster concert={concert} dim={0.35} className="absolute inset-0 h-full w-full" />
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
                className={`relative h-[64px] w-[96px] shrink-0 snap-start overflow-hidden rounded-xl border bg-black cursor-pointer ${featured === p.id ? "border-[#D9FF00]" : p.hottest ? "border-[#F7C948]" : "border-white/12"}`}
              >
                {featured === p.id ? (
                  <div className="flex h-full items-center justify-center font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase text-[#D9FF00]">
                    Watching
                  </div>
                ) : (
                  <PovView povId={p.id} mode="thumb" alt={`${p.label} POV`} className="h-full w-full object-cover" />
                )}
                {p.hottest && (
                  <span className="absolute left-1 top-1 rounded-full bg-[#F7C948] px-1.5 font-mono-tech text-[8px] font-bold uppercase text-[#2A1A00]">
                    🔥 Hot
                  </span>
                )}
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/90 to-transparent px-1.5 pt-3 pb-1 text-left font-mono-tech text-[9px] font-bold uppercase text-white">
                  {p.label}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Pops in only while a hottest POV is crowned and you're not already on it. */}
        {hottest && featured !== hottest.id && !gone && (
          <div className="mt-2 flex justify-center">
            <HottestPovButton pov={hottest} onClick={() => setPick(hottest.id)} className="w-full md:w-auto md:min-w-[360px]" />
          </div>
        )}
      </footer>
    </div>
  );
}

/* -------------------------------------------------------------------- page */

/**
 * /live/watch — the in-app live browser. Lives scroll by on their own (one every
 * AUTO_MS) until the user picks one and enters it. Swiping by hand restarts the timer.
 *   ?c=<id>             start the browser on that concert
 *   ?c=<id>&pov=<povId> open that concert straight on a POV ("stage" = stage feed)
 */
export function LiveWatchPage() {
  const { concerts, loaded, error } = useCatalog();
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [cycle, setCycle] = useState(0); // restarts the auto timer / progress bar
  const [room, setRoom] = useState<{ id: string; pov: string | null } | null>(null);
  const holdRef = useRef(false);
  const pushedRef = useRef(false);
  const initRef = useRef(false);

  const activeIndex = Math.max(0, concerts.findIndex((c) => c.id === activeId));

  const scrollToId = useCallback((id: string, behavior: ScrollBehavior) => {
    const scroller = scrollerRef.current;
    const el = scroller?.querySelector<HTMLElement>(`[data-live-id="${CSS.escape(id)}"]`);
    if (scroller && el) scroller.scrollTo({ top: el.offsetTop, behavior });
  }, []);

  // Deep link (?c / ?pov), applied once the catalog has arrived.
  useEffect(() => {
    if (!loaded || initRef.current) return;
    initRef.current = true;
    const q = new URLSearchParams(window.location.search);
    const c = sanitizeIdParam(q.get("c"));
    const pov = sanitizeIdParam(q.get("pov"));
    const start = (c && concerts.some((x) => x.id === c) ? c : concerts[0]?.id) ?? null;
    setActiveId(start);
    if (start) requestAnimationFrame(() => scrollToId(start, "instant"));
    if (c && pov) setRoom({ id: c, pov });
  }, [loaded, concerts, scrollToId]);

  // Track the slide on screen.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || concerts.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= 0.6) {
            const id = e.target.getAttribute("data-live-id");
            if (id) setActiveId(id);
          }
        }
      },
      { root: scroller, threshold: [0.6] }
    );
    scroller.querySelectorAll("[data-live-id]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [concerts]);

  // Auto-scroll: next live every AUTO_MS, looping, paused while a live is open,
  // while a finger is on the screen, or when the user switches it off.
  useEffect(() => {
    if (!auto || room || concerts.length < 2) return;
    const t = setTimeout(() => {
      if (holdRef.current || document.visibilityState !== "visible") {
        setCycle((n) => n + 1);
        return;
      }
      const next = concerts[(activeIndex + 1) % concerts.length];
      if (next) scrollToId(next.id, "smooth");
    }, AUTO_MS);
    return () => clearTimeout(t);
  }, [auto, room, concerts, activeIndex, cycle, scrollToId]);

  const enter = useCallback((id: string, pov?: string) => {
    const p = pov ?? STAGE;
    setRoom({ id, pov: p });
    // Own history entry, so the phone's Back button returns to browsing.
    window.history.pushState({ lcRoom: true }, "", liveWatchUrl(id, p));
    pushedRef.current = true;
  }, []);

  const exit = useCallback(() => {
    if (pushedRef.current) {
      window.history.back(); // popstate below closes the room
      return;
    }
    const id = room?.id;
    setRoom(null);
    window.history.replaceState(null, "", liveWatchUrl(id));
    if (id && concerts.some((c) => c.id === id)) {
      setActiveId(id);
      requestAnimationFrame(() => scrollToId(id, "instant"));
    }
  }, [room, concerts, scrollToId]);

  useEffect(() => {
    const onPop = () => {
      if (!pushedRef.current) return;
      pushedRef.current = false;
      setRoom(null);
      setCycle((n) => n + 1);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const roomFallback = room ? concerts.find((c) => c.id === room.id) ?? null : null;

  return (
    // The root layout forces direct <body> children to position:relative, so the
    // full-screen page lives inside this wrapper (same as the module's dock).
    <div data-lego-ui="live-watch">
    <main className="fixed inset-0 z-[20] bg-black text-[#F7F7F2]">
      {/* Browser of lives */}
      <div
        ref={scrollerRef}
        onPointerDown={() => (holdRef.current = true)}
        onPointerUp={() => (holdRef.current = false)}
        onPointerCancel={() => (holdRef.current = false)}
        className="no-scrollbar h-full w-full snap-y snap-mandatory overflow-y-auto overscroll-contain"
        aria-hidden={room ? true : undefined}
      >
        {concerts.map((c) => (
          <LiveSlide key={c.id} concert={c} active={!room && c.id === (activeId ?? concerts[0]?.id)} onEnter={(pov) => enter(c.id, pov)} />
        ))}
      </div>

      {/* Top bar over the browser */}
      {!room && (
        <header className="pointer-events-none fixed inset-x-0 top-0 z-10 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-6">
          {concerts.length > 1 && (
            <div className="mb-2.5 flex gap-1">
              {concerts.map((c, i) => (
                <div key={c.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/20">
                  {i < activeIndex && <div className="h-full w-full bg-white/85" />}
                  {i === activeIndex && (
                    <div
                      key={`${c.id}-${cycle}-${auto}`}
                      className={`h-full w-full bg-[#D9FF00] ${auto ? "lc-auto-bar" : ""}`}
                      style={auto ? { animationDuration: `${AUTO_MS}ms` } : undefined}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <Link
              href="/live"
              aria-label="All live concerts"
              className="glass-pill pointer-events-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="min-w-0 flex-1 font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase">
              <div className="flex items-center gap-1.5 text-[#FF2A85]">
                <span className="lc-dot h-2 w-2 rounded-full bg-[#FF2A85]" />{" "}
                {concerts[activeIndex]?.recorded ? "Concerts" : "Live now"}
              </div>
              {concerts.length > 0 && (
                <div className="text-[#9CA3AF]">
                  {activeIndex + 1} / {concerts.length}
                </div>
              )}
            </div>
            {concerts.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  setAuto((a) => !a);
                  setCycle((n) => n + 1);
                }}
                aria-pressed={auto}
                className="glass-pill pointer-events-auto inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase cursor-pointer"
              >
                {auto ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {auto ? "Auto" : "Paused"}
              </button>
            )}
            <Link
              href="/"
              aria-label="Back to the solar system"
              className="glass-pill pointer-events-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
            >
              <X className="h-4 w-4" />
            </Link>
          </div>
        </header>
      )}

      {/* Empty / loading states */}
      {!loaded && (
        <div className="absolute inset-0 flex items-center justify-center font-mono-tech text-[11px] tracking-[0.2em] uppercase text-[#9CA3AF]">
          Scanning stages…
        </div>
      )}
      {loaded && concerts.length === 0 && !room && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <Radio className="h-7 w-7 text-[#FF2A85]" />
          <div className="text-lg font-bold">{error ? "Couldn't reach the stages" : "Nothing live right now"}</div>
          <Link href="/live" className="liquid-cta rounded-full px-5 py-2.5 text-[11px] font-bold tracking-[0.16em] uppercase">
            All live concerts
          </Link>
        </div>
      )}

      {room && (
        <LiveRoom
          key={room.id}
          concertId={room.id}
          initialPov={room.pov}
          fallback={roomFallback}
          onExit={exit}
        />
      )}
    </main>
    </div>
  );
}
