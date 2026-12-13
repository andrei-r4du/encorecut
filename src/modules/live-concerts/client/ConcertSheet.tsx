"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Eye, Play, Users, X } from "lucide-react";
import type { ConcertDetail } from "@/modules/live-concerts/types";
import { SOURCE_LABEL, liveApi, liveWatchUrl } from "@/modules/live-concerts/client/store";
import { Chip, HottestPovButton, LivePoster, LiveStatusChip, sourceLinkLabel } from "@/modules/live-concerts/client/live-ui";
import { sanitizeExternalUrl } from "@/components/security/sanitize";

const POLL_MS = 4000;

/**
 * Concert pop-up (planet tap / /live card): a picture of the live, the way out to the
 * original event page, and the way into the in-app live browser. Watching happens on
 * /live/watch, so the pop-up itself stays light (no players, no POV streams).
 */
export function ConcertSheet({
  concertId,
  onClose,
}: {
  concertId: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [detail, setDetail] = useState<ConcertDetail | null>(null);
  const [gone, setGone] = useState(false);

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const povs = detail?.povs ?? [];
  const hottest = povs.find((p) => p.hottest) ?? null;
  const viewers = povs.reduce((n, p) => n + p.viewers, 0);
  const where = [detail?.venue, detail?.city].filter(Boolean).join(" · ");
  const safeEventUrl = sanitizeExternalUrl(detail?.eventUrl);

  const goWatch = (pov?: string) => {
    onClose();
    router.push(liveWatchUrl(concertId, pov));
  };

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
              <LiveStatusChip concert={detail} />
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
          {/* Picture of the live */}
          <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black">
            {detail ? (
              <LivePoster concert={detail} dim={0.15} className="h-full w-full" />
            ) : (
              <div className="h-full w-full bg-black" />
            )}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
            {gone ? (
              <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-6 text-center text-sm text-[#9CA3AF]">
                This concert is no longer live.
              </div>
            ) : (
              detail && (
                <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex flex-wrap items-center gap-1.5">
                  {detail.demo && <Chip>Demo feed</Chip>}
                  {povs.length > 0 && (
                    <Chip>
                      <Users className="h-2.5 w-2.5" /> {povs.length} crowd POV{povs.length === 1 ? "" : "s"}
                    </Chip>
                  )}
                  {viewers > 0 && (
                    <Chip>
                      <Eye className="h-2.5 w-2.5" /> {viewers}
                    </Chip>
                  )}
                </div>
              )
            )}
          </div>

          {/* Actions: in-app live browser + the original event / stream page */}
          {detail && !gone && (
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => goWatch()}
                className="liquid-cta inline-flex flex-1 items-center justify-center gap-2 rounded-full px-5 py-3 text-[11px] font-bold tracking-[0.16em] uppercase cursor-pointer"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Watch lives
              </button>
              {safeEventUrl && (
                <a
                  href={safeEventUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="glass-pill inline-flex items-center gap-1.5 rounded-full px-4 py-3 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#F7F7F2] hover:border-[#00E5FF]/70"
                >
                  {sourceLinkLabel(detail.source)}
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          )}

          {/* Gold HOTTEST POV — only while one is crowned */}
          {hottest && !gone && (
            <div className="mt-3 flex justify-center">
              <HottestPovButton pov={hottest} onClick={() => goWatch(hottest.id)} className="w-full" />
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
