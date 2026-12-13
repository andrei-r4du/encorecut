"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Orbit, Play, Radio, Users } from "lucide-react";
import type { LiveConcert } from "@/modules/live-concerts/types";
import { LiveStatusChip } from "@/modules/live-concerts/client/live-ui";
import { computeOrbitSlots } from "@/modules/live-concerts/shared";
import {
  SOURCE_LABEL,
  liveWatchUrl,
  openConcert,
  startGoLive,
  useCatalog,
} from "@/modules/live-concerts/client/store";
import {
  sanitizeHexColor,
  sanitizeIdParam,
  sanitizeMediaUrl,
} from "@/components/security/sanitize";

function ConcertCard({ c, inOrbit }: { c: LiveConcert; inOrbit: boolean }) {
  const safeImageUrl = sanitizeMediaUrl(c.imageUrl);
  const safeAccent = sanitizeHexColor(c.accent, "#FF2A85");
  return (
    <button
      type="button"
      onClick={() => openConcert(c.id)}
      className="group relative flex w-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0B0C12]/80 text-left transition-colors hover:border-white/25 cursor-pointer"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden bg-black">
        {safeImageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={safeImageUrl}
            alt=""
            onError={(e) => (e.currentTarget.style.display = "none")}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover opacity-80 transition-transform duration-500 group-hover:scale-[1.03]"
          />
        ) : (
          <div
            className="h-full w-full"
            style={{
              background: `radial-gradient(circle at 30% 30%, ${safeAccent}55, transparent 60%), radial-gradient(circle at 80% 80%, #FF2A8540, transparent 55%), #07070A`,
            }}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent" />
        <div className="absolute left-2 top-2 flex flex-wrap gap-1.5">
          <LiveStatusChip concert={c} />
          {inOrbit && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#D9FF00] px-2 py-0.5 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase text-[#07070A]">
              <Orbit className="h-2.5 w-2.5" /> In orbit
            </span>
          )}
          {c.hottestPovId && (
            <span className="rounded-full bg-[#FF4D1C] px-2 py-0.5 font-mono-tech text-[9px] font-bold uppercase text-[#07070A]">
              🔥 Hot POV
            </span>
          )}
        </div>
        <div className="absolute right-2 bottom-2 flex gap-1.5">
          {c.povCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/60 px-2 py-0.5 font-mono-tech text-[9px] font-bold uppercase text-white">
              <Users className="h-2.5 w-2.5" /> {c.povCount} POV
            </span>
          )}
          {c.stream && (
            <span className="rounded-full border border-white/20 bg-black/60 px-2 py-0.5 font-mono-tech text-[9px] font-bold uppercase text-white">
              Watch in app
            </span>
          )}
        </div>
      </div>
      <div className="flex items-start gap-2 p-3">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: safeAccent, boxShadow: `0 0 10px ${safeAccent}` }} />
        <div className="min-w-0">
          <div className="truncate text-[15px] font-bold text-[#F7F7F2]">{c.title}</div>
          <div className="truncate font-mono-tech text-[10px] tracking-[0.14em] uppercase text-[#9CA3AF]">
            {[c.venue, c.city].filter(Boolean).join(" · ") || SOURCE_LABEL[c.source]}
          </div>
          <div className="mt-0.5 font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#636878]">
            {SOURCE_LABEL[c.source]}
          </div>
        </div>
      </div>
    </button>
  );
}

function GoLivePicker({ concerts, onClose }: { concerts: LiveConcert[]; onClose: () => void }) {
  const [name, setName] = useState("");
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Choose concert">
      <button type="button" aria-label="Close" onClick={onClose} className="lc-fade-in absolute inset-0 bg-black/60 cursor-default" />
      <div className="glass-modal lc-sheet-in absolute inset-x-0 bottom-0 max-h-[80dvh] overflow-y-auto rounded-t-[26px] p-5 md:inset-x-auto md:top-1/2 md:bottom-auto md:left-1/2 md:w-[420px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-[26px]">
        <div className="font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase text-[#FF2A85]">Go live · where are you?</div>
        <div className="mt-3 space-y-1.5">
          {concerts.slice(0, 8).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                onClose();
                startGoLive({ concertId: c.id, title: c.title });
              }}
              className="flex w-full items-center gap-2.5 rounded-xl border border-white/10 bg-black/30 px-3 py-2.5 text-left hover:border-[#D9FF00]/60 cursor-pointer"
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: sanitizeHexColor(c.accent, "#FF2A85") }} />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{c.title}</span>
              <span className="shrink-0 font-mono-tech text-[9px] uppercase text-[#9CA3AF]">{c.city ?? c.venue ?? ""}</span>
            </button>
          ))}
        </div>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onClose();
            startGoLive({ concertTitle: name.trim(), title: name.trim() });
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value.slice(0, 70))}
            placeholder="Another concert…"
            className="min-w-0 flex-1 rounded-full border border-white/15 bg-black/40 px-4 py-2.5 text-sm outline-none placeholder:text-[#636878] focus:border-[#D9FF00]/60"
          />
          <button type="submit" disabled={!name.trim()} className="liquid-cta rounded-full px-4 text-[11px] font-bold tracking-[0.14em] uppercase disabled:opacity-40 cursor-pointer">
            Go
          </button>
        </form>
      </div>
    </div>
  );
}

/** /live — every concert live right now, the ones currently orbiting marked "In orbit". */
export function LiveConcertsPage() {
  const { concerts, sources, loaded, error } = useCatalog();
  const [now, setNow] = useState(() => Date.now());
  const [picker, setPicker] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Deep link: /live?c=<concertId>
  useEffect(() => {
    if (!loaded) return;
    const c = sanitizeIdParam(new URLSearchParams(window.location.search).get("c"));
    if (c) openConcert(c);
  }, [loaded]);

  const inOrbit = useMemo(
    () => new Set(computeOrbitSlots(concerts.map((c) => c.id), now).filter(Boolean) as string[]),
    [concerts, now]
  );
  const local = concerts.filter((c) => c.scope === "local");
  const intl = concerts.filter((c) => c.scope === "international");

  const section = (title: string, list: LiveConcert[]) =>
    list.length > 0 && (
      <section className="mt-6">
        <h2 className="mb-2.5 flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase text-[#9CA3AF]">
          {title} <span className="text-[#F7F7F2]">{list.length}</span>
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((c) => (
            <ConcertCard key={c.id} c={c} inOrbit={inOrbit.has(c.id)} />
          ))}
        </div>
      </section>
    );

  return (
    <main className="mx-auto min-h-[100dvh] w-full max-w-6xl px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-16 text-[#F7F7F2] md:px-8">
      <header className="sticky top-0 z-10 -mx-4 flex items-center gap-3 bg-[#07070A]/75 px-4 py-3 backdrop-blur-xl md:-mx-8 md:px-8">
        <Link
          href="/"
          aria-label="Back to the solar system"
          className="glass-pill flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.24em] uppercase text-[#FF2A85]">
            <span className="lc-dot h-2 w-2 rounded-full bg-[#FF2A85]" />{" "}
            {concerts.some((c) => !c.recorded) ? "On air now" : "Live & recorded"}
          </div>
          <h1 className="truncate text-xl font-bold md:text-2xl">Live Concerts</h1>
        </div>
        {concerts.length > 0 && (
          <Link
            href={liveWatchUrl()}
            aria-label="Watch lives"
            className="glass-pill inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#F7F7F2] sm:px-3.5"
          >
            <Play className="h-3.5 w-3.5 fill-current" /> <span className="hidden sm:inline">Watch</span>
          </Link>
        )}
        <button
          type="button"
          onClick={() => setPicker(true)}
          className="liquid-cta inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2.5 text-[11px] font-bold tracking-[0.16em] uppercase cursor-pointer"
        >
          <Radio className="h-3.5 w-3.5" /> Go live
        </button>
      </header>

      {!loaded && (
        <div className="mt-10 text-center font-mono-tech text-[11px] tracking-[0.2em] uppercase text-[#9CA3AF]">
          Scanning stages…
        </div>
      )}

      {loaded && concerts.length === 0 && (
        <div className="mx-auto mt-14 max-w-sm text-center">
          <Radio className="mx-auto h-7 w-7 text-[#FF2A85]" />
          <div className="mt-3 text-lg font-bold">{error ? "Couldn't reach the stages" : "Nothing live right now"}</div>
          <p className="mt-1 text-sm text-[#9CA3AF]">At a concert? Start the first live and it appears as a planet.</p>
        </div>
      )}

      {section("Local", local)}
      {section("International", intl)}

      {sources && (
        <footer className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-white/8 pt-4 font-mono-tech text-[9px] tracking-[0.16em] uppercase text-[#636878]">
          <span>Sources</span>
          {(Object.keys(sources) as Array<keyof typeof sources>).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className={`h-1.5 w-1.5 rounded-full ${sources[k] ? "bg-[#D9FF00]" : "bg-white/20"}`} />
              {SOURCE_LABEL[k]}
            </span>
          ))}
        </footer>
      )}

      {picker && <GoLivePicker concerts={concerts} onClose={() => setPicker(false)} />}
    </main>
  );
}
