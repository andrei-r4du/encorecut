"use client";

import { useId, useState } from "react";
import type { LiveConcert, PovSummary } from "@/modules/live-concerts/types";
import { formatDistance } from "@/modules/live-concerts/shared";
import { sanitizeHexColor, sanitizeMediaUrl } from "@/components/security/sanitize";

/** Small status pill used across the live-concert screens. */
export function Chip({
  children,
  tone = "muted",
}: {
  children: React.ReactNode;
  tone?: "muted" | "hot" | "live";
}) {
  const cls =
    tone === "hot"
      ? "bg-[#FF4D1C] text-[#07070A]"
      : tone === "live"
        ? "bg-[#FF2A85] text-[#07070A]"
        : "border border-white/15 bg-black/40 text-[#D1D5DB]";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase ${cls}`}
    >
      {children}
    </span>
  );
}

/**
 * "Live" pill for concerts on air now; real concerts recorded earlier get an
 * honest "Recorded live · <when>" pill instead.
 */
export function LiveStatusChip({ concert }: { concert?: Pick<LiveConcert, "recorded"> | null }) {
  if (concert?.recorded) {
    return (
      <Chip>
        <span className="h-1.5 w-1.5 rounded-full bg-[#FF2A85]" /> Recorded live · {concert.recorded}
      </Chip>
    );
  }
  return (
    <Chip tone="live">
      <span className="lc-dot h-1.5 w-1.5 rounded-full bg-[#07070A]" /> Live
    </Chip>
  );
}

/** Label for the "open the original" link. */
export function sourceLinkLabel(source: LiveConcert["source"]): string {
  return source === "youtube" || source === "recording" ? "YouTube" : "Event";
}

/**
 * Generic stage artwork: light beams, a lit stage and a crowd with raised hands,
 * tinted with the concert's accent. Used whenever a concert has no cover photo
 * (or the photo fails to load), so every live always has a picture.
 */
function GenericStageArt({ accent }: { accent: string }) {
  // Unique gradient ids: several posters (different accents) share one page.
  const uid = useId().replace(/:/g, "");
  const glowId = `lc-glow-${uid}`;
  const beamId = `lc-beam-${uid}`;
  const crowd = Array.from({ length: 16 }, (_, i) => i);
  return (
    <svg
      viewBox="0 0 400 300"
      preserveAspectRatio="xMidYMid slice"
      className="absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={glowId} cx="50%" cy="58%" r="60%">
          <stop offset="0%" stopColor={accent} stopOpacity="0.55" />
          <stop offset="55%" stopColor={accent} stopOpacity="0.08" />
          <stop offset="100%" stopColor="#07070A" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={beamId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.5" />
          <stop offset="100%" stopColor={accent} stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="400" height="300" fill="#07070A" />
      <rect width="400" height="300" fill={`url(#${glowId})`} />
      {[60, 140, 260, 340].map((x, i) => (
        <polygon
          key={x}
          points={`${x - 6},0 ${x + 6},0 ${x + (i < 2 ? 70 : -70) + 40},210 ${x + (i < 2 ? 70 : -70) - 40},210`}
          fill={`url(#${beamId})`}
          opacity={0.35}
        />
      ))}
      {[60, 140, 260, 340].map((x) => (
        <circle key={`l${x}`} cx={x} cy={4} r={5} fill="#FFFFFF" opacity={0.9} />
      ))}
      <rect x="70" y="168" width="260" height="10" rx="2" fill={accent} opacity={0.55} />
      <rect x="40" y="178" width="320" height="40" fill="#0D0E14" />
      {/* performer */}
      <circle cx="200" cy="128" r="9" fill="#07070A" />
      <path d="M188 168 L192 138 Q200 132 208 138 L212 168 Z" fill="#07070A" />
      <path d="M207 142 L224 116" stroke="#07070A" strokeWidth="5" strokeLinecap="round" />
      {/* crowd */}
      {crowd.map((i) => {
        const x = 12 + i * 25 + (i % 2) * 6;
        const y = 248 + (i % 3) * 7;
        const handUp = i % 3 !== 1;
        return (
          <g key={i} fill="#030304">
            <circle cx={x} cy={y - 18} r={9} />
            <rect x={x - 12} y={y - 9} width={24} height={60} rx={10} />
            {handUp && (
              <path
                d={`M${x + 8} ${y - 6} L${x + 16} ${y - 40}`}
                stroke="#030304"
                strokeWidth={6}
                strokeLinecap="round"
              />
            )}
          </g>
        );
      })}
      {/* a couple of phone screens filming */}
      <rect x="114" y="205" width="9" height="14" rx="2" fill={accent} opacity={0.85} />
      <rect x="289" y="212" width="9" height="14" rx="2" fill="#FFFFFF" opacity={0.7} />
    </svg>
  );
}

/** The picture shown for a live: its cover photo, or the generic stage artwork. */
export function LivePoster({
  concert,
  className = "",
  dim = 0.25,
}: {
  concert: Pick<LiveConcert, "imageUrl" | "accent" | "title">;
  className?: string;
  /** 0..1 darkening on top of the photo so overlaid text stays readable. */
  dim?: number;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const safeImageUrl = sanitizeMediaUrl(concert.imageUrl);
  const safeAccent = sanitizeHexColor(concert.accent, "#FF2A85");
  const showPhoto = Boolean(safeImageUrl) && failedUrl !== safeImageUrl;
  return (
    <div className={`relative overflow-hidden bg-[#07070A] ${className}`}>
      <GenericStageArt accent={safeAccent} />
      {showPhoto && safeImageUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={safeImageUrl}
          alt={concert.title}
          loading="lazy"
          decoding="async"
          onError={() => setFailedUrl(safeImageUrl)}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (
              safeImageUrl.includes("i.ytimg.com") &&
              img.naturalWidth <= 120 &&
              img.naturalHeight <= 90
            ) {
              setFailedUrl(safeImageUrl);
            }
          }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      {dim > 0 && (
        <div className="absolute inset-0 bg-black" style={{ opacity: dim }} />
      )}
    </div>
  );
}

/**
 * Gold "HOTTEST POV" call-to-action. Callers render it only while a hottest POV
 * is actually crowned, so it pops in when one is picked and disappears otherwise.
 */
export function HottestPovButton({
  pov,
  onClick,
  className = "",
}: {
  pov: { id: string; label?: PovSummary["label"]; distanceM?: PovSummary["distanceM"] };
  onClick: () => void;
  className?: string;
}) {
  const dist = formatDistance(pov.distanceM);
  return (
    <button
      key={pov.id}
      type="button"
      onClick={onClick}
      className={`lc-gold-in inline-flex min-h-[48px] max-w-full items-center justify-center gap-2 rounded-full border border-[#FFE9A3]/80 px-5 py-3 font-mono-tech text-[11px] font-bold tracking-[0.16em] uppercase text-[#2A1A00] shadow-[0_12px_36px_-10px_rgba(245,183,0,0.85),inset_0_1px_0_rgba(255,255,255,0.75)] cursor-pointer ${className}`}
      style={{
        background:
          "linear-gradient(180deg, #FFE9A3 0%, #F7C948 42%, #E0A100 78%, #B97F00 100%)",
      }}
    >
      <span aria-hidden="true">🔥</span>
      <span className="truncate">
        Hottest POV
        {pov.label ? ` · ${pov.label}` : ""}
        {dist ? ` · ${dist}` : ""}
      </span>
    </button>
  );
}
