"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  GO_LIVE_EVENT,
  OPEN_CONCERT_EVENT,
  useCatalog,
} from "@/modules/live-concerts/client/store";
import dynamic from "next/dynamic";
import type { GoLiveTarget } from "@/modules/live-concerts/client/GoLive";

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

function LiveButton() {
  const router = useRouter();
  const { concerts } = useCatalog();
  const count = concerts.length;
  return (
    <button
      type="button"
      onClick={() => router.push("/live")}
      aria-label={`Live Concerts (${count} live)`}
      className="glass-pill lc-fade-in pointer-events-auto fixed bottom-[52px] left-3 z-[26] inline-flex h-[26px] items-center gap-1.5 rounded-full px-3 font-mono-tech text-[9px] font-bold tracking-[0.16em] uppercase text-[#F7F7F2] transition-colors hover:border-[#FF2A85]/70 cursor-pointer lg:bottom-4 lg:left-5 lg:h-[38px] lg:gap-2 lg:px-4 lg:text-[11px]"
    >
      <span className="lc-dot h-2 w-2 rounded-full bg-[#FF2A85] shadow-[0_0_10px_#FF2A85]" />
      <span>Live Concerts</span>
      {count > 0 && (
        <span className="rounded-full bg-[#FF2A85] px-1.5 py-px text-[9px] leading-none text-[#07070A] lg:text-[10px]">
          {count}
        </span>
      )}
    </button>
  );
}

/**
 * Global entry point of the module (mounted once by the LEGO host in the root layout):
 *  - bottom-left "Live Concerts" button on the Solar System overview,
 *  - the concert viewer sheet (opened by a planet tap or from /live),
 *  - the full-screen "Go Live" POV broadcaster.
 */
export function LiveConcertsDock() {
  const pathname = usePathname();
  const isHome = pathname === "/";
  const overview = useSolarOverview(isHome);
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
      {overview && !openId && !goLive && <LiveButton />}
      {openId && !goLive && (
        <ConcertSheet concertId={openId} onClose={() => setOpenId(null)} />
      )}
      {goLive && <GoLive target={goLive} onClose={() => setGoLive(null)} />}
    </div>
  );
}
