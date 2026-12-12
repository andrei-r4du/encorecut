"use client";

import { useEffect, useRef, useState } from "react";
import { liveApi } from "@/modules/live-concerts/client/store";

/**
 * Shows a fan POV.
 *  - "live": one MJPEG connection (smooth, ~5 fps), falls back to snapshot polling if blocked.
 *  - "thumb": cheap snapshot every 2.5 s for the small tiles.
 */
export function PovView({
  povId,
  mode,
  alt,
  className = "",
}: {
  povId: string;
  mode: "live" | "thumb";
  alt: string;
  className?: string;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [polling, setPolling] = useState(mode === "thumb");
  const [src, setSrc] = useState<string | null>(
    mode === "live" ? liveApi.povStream(povId) : null
  );

  useEffect(() => {
    setPolling(mode === "thumb");
    setSrc(mode === "live" ? liveApi.povStream(povId) : null);
  }, [povId, mode]);

  useEffect(() => {
    if (!polling) return;
    let alive = true;
    const every = mode === "thumb" ? 2500 : 400;
    const load = () => {
      const probe = new Image();
      probe.onload = () => alive && setSrc(probe.src);
      probe.src = `${liveApi.povFrame(povId)}?t=${Date.now()}`;
    };
    load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, every);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [polling, povId, mode]);

  // Close the MJPEG connection when the viewer unmounts (src changes close it on their own).
  useEffect(
    () => () => {
      if (imgRef.current) imgRef.current.removeAttribute("src");
    },
    []
  );

  if (!src) return <div className={`bg-black ${className}`} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      draggable={false}
      onError={() => {
        if (mode === "live" && !polling) setPolling(true);
      }}
      className={`bg-black object-contain ${className}`}
    />
  );
}
