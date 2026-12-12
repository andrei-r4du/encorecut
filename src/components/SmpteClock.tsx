"use client";

import { useEffect, useState } from "react";

export function SmpteClock({
  onTriggerFallback,
  compact = false,
}: {
  onTriggerFallback?: () => void;
  compact?: boolean;
}) {
  const [tc, setTc] = useState("22:15:04:00");

  useEffect(() => {
    const update = () => {
      const now = new Date();
      const hh = String(now.getHours()).padStart(2, "0");
      const mm = String(now.getMinutes()).padStart(2, "0");
      const ss = String(now.getSeconds()).padStart(2, "0");
      const ff = String(Math.floor((now.getMilliseconds() / 1000) * 30)).padStart(
        2,
        "0"
      );
      setTc(`${hh}:${mm}:${ss}:${ff}`);
    };
    update();
    const id = setInterval(update, 100);
    return () => clearInterval(id);
  }, []);

  if (onTriggerFallback) {
    return (
      <button
        type="button"
        onClick={onTriggerFallback}
        title="Instant Stage Preview (Click or Ctrl+Shift+F)"
        className="font-mono-tech text-[11px] tracking-widest text-[#636878] hover:text-[#D9FF00] transition-colors cursor-pointer"
      >
        TC {tc}
      </button>
    );
  }

  return (
    <span
      className={`font-mono-tech tracking-wider text-[#D9FF00] ${
        compact ? "text-xs" : "text-sm"
      }`}
    >
      {tc}
    </span>
  );
}
