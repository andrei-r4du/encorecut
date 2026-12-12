"use client";

interface LiveStageTickerProps {
  stageName?: string;
  items?: string[];
}

const DEFAULT_ITEMS = [
  "01 LIVE STAGE ENGINE",
  "9:16 H.264 / -14 LUFS MASTER",
  "STUDIO REPLACE + RESCUE EQ",
  "ZERO-ACCOUNT LOCAL PIPELINE",
  "24FPS BEAT-SYNCED VISUALS",
  "REAL-TIME WAR ROOM SYNC",
];

export function LiveStageTicker({
  stageName,
  items = DEFAULT_ITEMS,
}: LiveStageTickerProps) {
  const feed = stageName
    ? [`LIVE // ${stageName.toUpperCase()}`, ...items]
    : items;

  const trackContent = (
    <div className="flex shrink-0 items-center gap-6 pr-6">
      {feed.map((label, idx) => (
        <span
          key={`${label}-${idx}`}
          className="inline-flex items-center gap-3 whitespace-nowrap font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#9CA3AF]"
        >
          <span
            className="h-1.5 w-1.5 rotate-45"
            style={{
              backgroundColor: idx % 2 === 0 ? "#D9FF00" : "#FF4D1C",
            }}
          />
          <span className={idx === 0 ? "text-[#F7F7F2]" : ""}>{label}</span>
        </span>
      ))}
    </div>
  );

  return (
    <div
      aria-label="Live stage status ticker"
      className="relative mb-7 overflow-hidden rounded-full border border-white/12 bg-white/[0.03] py-2 backdrop-blur-md"
    >
      <div className="ticker-track flex w-max items-center">
        {trackContent}
        {trackContent}
      </div>
    </div>
  );
}
