"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import {
  GO_LIVE_EVENT,
  OPEN_CONCERT_EVENT,
  SOURCE_LABEL,
  openConcert,
  startGoLive,
  useCatalog,
} from "@/modules/live-concerts/client/store";
import dynamic from "next/dynamic";
import type { GoLiveTarget } from "@/modules/live-concerts/client/GoLive";
import { sanitizeHexColor } from "@/components/security/sanitize";

// The dock is mounted on every page; its sheet and the camera broadcaster are only
// needed once a concert is opened, so they load on demand.
const ConcertSheet = dynamic(
  () => import("@/modules/live-concerts/client/ConcertSheet").then((m) => m.ConcertSheet),
  { ssr: false }
);
const GoLive = dynamic(
  () => import("@/modules/live-concerts/client/GoLive").then((m) => m.GoLive),
  { ssr: false }
);

const MODULE_CSS = `
@keyframes lcPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.7)}}
@keyframes lcSheetIn{from{opacity:0;transform:translate3d(0,24px,0)}to{opacity:1;transform:none}}
@keyframes lcFadeIn{from{opacity:0}to{opacity:1}}
@keyframes lcGoldIn{0%{opacity:0;transform:translate3d(0,14px,0) scale(.9)}60%{opacity:1;transform:translate3d(0,-2px,0) scale(1.03)}100%{opacity:1;transform:none}}
@keyframes lcAutoBar{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes lcHot{0%{opacity:0;transform:translate3d(-50%,-8px,0) scale(.92)}12%,88%{opacity:1;transform:translate3d(-50%,0,0) scale(1)}100%{opacity:0;transform:translate3d(-50%,0,0) scale(1)}}
.lc-sheet-in{animation:lcSheetIn .28s cubic-bezier(.2,.8,.2,1) both}
.lc-fade-in{animation:lcFadeIn .22s ease-out both}
.lc-dot{animation:lcPulse 1.4s ease-in-out infinite}
.lc-hot{animation:lcHot 4.2s ease-out both}
.lc-gold-in{animation:lcGoldIn .42s cubic-bezier(.2,.8,.2,1) both}
.lc-auto-bar{transform-origin:left;animation:lcAutoBar linear both}
@media (prefers-reduced-motion:reduce){.lc-sheet-in,.lc-fade-in,.lc-dot,.lc-hot,.lc-gold-in{animation:none}}
`;

/** Reads the core scene's state from its data attributes (no coupling to core React state). */
function useSolarOverview(enabled: boolean): boolean {
  const [overview, setOverview] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const read = () => {
      const el = document.querySelector<HTMLElement>("[data-solar-planet]");
      setOverview(
        Boolean(el) &&
          el!.getAttribute("data-solar-planet") === "system" &&
          el!.getAttribute("data-solar-moon") === "none"
      );
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-solar-planet", "data-solar-moon"],
    });
    return () => mo.disconnect();
  }, [enabled]);
  return enabled && overview;
}

/** Resolves the unified bottom HUD slot element when mounted on the Solar System view. */
function useHudSlot(slotId: string, enabled: boolean): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!enabled) {
      setSlot(null);
      return;
    }
    const sync = () => {
      const el = document.getElementById(slotId);
      setSlot((prev) => (prev === el ? prev : el));
    };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [slotId, enabled]);
  return enabled ? slot : null;
}

function LiveButton() {
  const router = useRouter();
  const { concerts, loaded } = useCatalog();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const count = concerts.length;

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPopoverOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [popoverOpen]);

  return (
    <div ref={wrapRef} className="relative flex items-center">
      {popoverOpen && (
        <div
          role="dialog"
          aria-label="Live Concerts"
          data-live-concerts-popover="true"
          className="lc-sheet-in pointer-events-auto absolute bottom-full left-0 z-50 mb-2 w-[min(340px,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-white/15 bg-[#07070A]/94 text-[#F7F7F2] shadow-[0_24px_60px_rgba(0,0,0,0.88)] backdrop-blur-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2.5">
            <div className="flex items-center gap-2 font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase">
              <span className="lc-dot h-2 w-2 rounded-full bg-[#FF2A85] shadow-[0_0_8px_#FF2A85]" />
              <span>Live Concerts</span>
              {count > 0 && (
                <span className="rounded-full bg-[#FF2A85] px-1.5 py-px text-[9px] leading-none text-[#07070A]">
                  {count}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPopoverOpen(false);
                  startGoLive({});
                }}
                className="rounded-full border border-[#FF2A85]/45 bg-[#FF2A85]/12 px-2 py-1 font-mono-tech text-[9px] font-bold tracking-wider uppercase text-[#FF2A85] transition-colors hover:bg-[#FF2A85]/22 cursor-pointer"
              >
                Go Live
              </button>
              <button
                type="button"
                onClick={() => {
                  setPopoverOpen(false);
                  router.push("/live");
                }}
                className="rounded-full border border-white/15 bg-white/[0.04] px-2 py-1 font-mono-tech text-[9px] font-medium tracking-wider uppercase text-[#D1D5DB] transition-colors hover:border-white/30 hover:text-[#F7F7F2] cursor-pointer"
              >
                Wall ↗
              </button>
            </div>
          </div>

          <div className="max-h-[min(55vh,calc(100dvh-212px))] divide-y divide-white/[0.06] overflow-y-auto">
            {concerts.length === 0 ? (
              <div className="px-4 py-6 text-center font-mono-tech text-[10px] tracking-wider uppercase text-[#9CA3AF]">
                {loaded ? "No concerts live right now" : "Loading live stages..."}
              </div>
            ) : (
              concerts.map((c) => {
                const safeAccent = sanitizeHexColor(c.accent, "#FF2A85");
                const location = [c.venue, c.city].filter(Boolean).join(" · ");
                const badge = c.recorded
                  ? `REC ${c.recorded}`
                  : c.demo
                    ? "DEMO"
                    : "LIVE";
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setPopoverOpen(false);
                      openConcert(c.id);
                    }}
                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.06] cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-[#F7F7F2]">
                        {c.title}
                      </div>
                      <div className="mt-0.5 truncate font-mono-tech text-[10px] text-[#9CA3AF]">
                        {location || SOURCE_LABEL[c.source]}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {c.hottestPovId && (
                        <span className="rounded-full bg-[#D9FF00]/15 px-1.5 py-0.5 font-mono-tech text-[9px] font-bold uppercase text-[#D9FF00]">
                          HOT POV
                        </span>
                      )}
                      <span
                        className="rounded-full border px-1.5 py-0.5 font-mono-tech text-[9px] font-bold tracking-wider uppercase"
                        style={{
                          borderColor: `${safeAccent}55`,
                          color: safeAccent,
                          backgroundColor: `${safeAccent}14`,
                        }}
                      >
                        {badge}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      <button
        type="button"
        data-live-concerts-trigger="true"
        data-tour="live-concerts"
        aria-haspopup="dialog"
        aria-expanded={popoverOpen}
        onClick={() => setPopoverOpen((prev) => !prev)}
        aria-label={`Live Concerts (${count} live)`}
        className={`lc-fade-in pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full border font-mono-tech text-[11px] font-medium tracking-wider uppercase leading-none text-[#F7F7F2] backdrop-blur-md transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00E5FF] cursor-pointer sm:h-9 sm:px-3 ${
          popoverOpen
            ? "border-white/25 bg-white/[0.08] px-2.5"
            : "border-white/12 bg-[#07070A]/75 px-2.5 hover:border-white/25 hover:bg-white/[0.06]"
        }`}
      >
        <span className="lc-dot h-2 w-2 shrink-0 rounded-full bg-[#FF2A85] shadow-[0_0_10px_#FF2A85]" />
        <span className="whitespace-nowrap">Live Concerts</span>
        {count > 0 && (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#FF2A85] px-1 font-mono-tech text-[10px] font-bold leading-none text-[#07070A]">
            {count}
          </span>
        )}
      </button>
    </div>
  );
}

/**
 * Global entry point of the module (mounted once by the LEGO host in the root layout):
 *  - bottom-left "Live Concerts" button portaled into the unified bottom HUD on Solar System overview,
 *  - upward popover list of live concerts + link to /live,
 *  - the concert viewer sheet (opened by a planet tap or popover selection),
 *  - the full-screen "Go Live" POV broadcaster.
 */
export function LiveConcertsDock() {
  const pathname = usePathname();
  const isHome = pathname === "/";
  const overview = useSolarOverview(isHome);
  const liveSlot = useHudSlot("encorecut-hud-live-slot", isHome);
  const [openId, setOpenId] = useState<string | null>(null);
  const [goLive, setGoLive] = useState<GoLiveTarget | null>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ concertId?: string }>).detail?.concertId;
      if (id) setOpenId(id);
    };
    const onGoLive = (e: Event) => {
      const detail = (e as CustomEvent<GoLiveTarget>).detail;
      if (detail) setGoLive(detail);
    };
    window.addEventListener(OPEN_CONCERT_EVENT, onOpen);
    window.addEventListener(GO_LIVE_EVENT, onGoLive);
    return () => {
      window.removeEventListener(OPEN_CONCERT_EVENT, onOpen);
      window.removeEventListener(GO_LIVE_EVENT, onGoLive);
    };
  }, []);

  return (
    // The root layout forces direct <body> children to position:relative, so fixed UI lives inside this wrapper.
    <div data-lego-ui="live-concerts">
      <style>{MODULE_CSS}</style>
      {overview && !openId && !goLive && liveSlot && createPortal(<LiveButton />, liveSlot)}
      {openId && !goLive && (
        <ConcertSheet concertId={openId} onClose={() => setOpenId(null)} />
      )}
      {goLive && <GoLive target={goLive} onClose={() => setGoLive(null)} />}
    </div>
  );
}
