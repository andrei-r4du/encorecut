"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Eye, MapPin, RefreshCw, X } from "lucide-react";
import type { FrameAck, StartPovResponse } from "@/modules/live-concerts/types";
import { formatDistance } from "@/modules/live-concerts/shared";
import { liveApi, refreshCatalog } from "@/modules/live-concerts/client/store";

export interface GoLiveTarget {
  concertId?: string;
  concertTitle?: string;
  title?: string;
}

type Phase = "ready" | "starting" | "live" | "ended" | "error";

const LABEL_KEY = "encorecut.lc.povLabel";
const TARGET_FRAME_MS = 200; // ~5 fps
const MAX_SIDE = 560;

function readLabel(): string {
  try {
    return localStorage.getItem(LABEL_KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * Full-screen POV broadcaster. Sends small JPEG frames (+ GPS & crowd loudness for the
 * HOTTEST POV ranking). Audio never leaves the phone — the mic is only used as a level meter.
 */
export function GoLive({ target, onClose }: { target: GoLiveTarget; onClose: () => void }) {
  const [phase, setPhase] = useState<Phase>("ready");
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [ack, setAck] = useState<FrameAck | null>(null);
  const [hasGps, setHasGps] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [facing, setFacing] = useState<"environment" | "user">("environment");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const runningRef = useRef(false);
  const sessionRef = useRef<StartPovResponse | null>(null);
  const geoRef = useRef<{ lat: number; lng: number; acc: number } | null>(null);
  const geoWatchRef = useRef<number | null>(null);
  const dbRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const wakeRef = useRef<{ release: () => Promise<void> } | null>(null);
  const startedAtRef = useRef(0);

  const secure =
    typeof window !== "undefined" && window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);
  const title = target.title ?? target.concertTitle ?? "Concert";

  useEffect(() => setLabel(readLabel()), []);

  const teardown = useCallback(async (notifyServer: boolean) => {
    runningRef.current = false;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (geoWatchRef.current !== null) navigator.geolocation?.clearWatch(geoWatchRef.current);
    geoWatchRef.current = null;
    void audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    void wakeRef.current?.release().catch(() => {});
    wakeRef.current = null;
    const s = sessionRef.current;
    sessionRef.current = null;
    if (notifyServer && s) {
      await fetch(liveApi.pov(s.povId), {
        method: "DELETE",
        headers: { "x-pov-token": s.token },
        keepalive: true,
      }).catch(() => {});
      void refreshCatalog();
    }
  }, []);

  useEffect(() => () => void teardown(true), [teardown]);

  useEffect(() => {
    if (phase !== "live") return;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)), 1000);
    return () => clearInterval(id);
  }, [phase]);

  const openCamera = async (face: "environment" | "user", withAudio: boolean) => {
    const video: MediaTrackConstraints = {
      facingMode: { ideal: face },
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 15, max: 24 },
    };
    if (withAudio) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video,
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      } catch {
        // mic denied → camera only
      }
    }
    return navigator.mediaDevices.getUserMedia({ video, audio: false });
  };

  const startMeter = (stream: MediaStream) => {
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    try {
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(new MediaStream([track])).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const tick = () => {
        if (!runningRef.current || audioCtxRef.current !== ctx) return;
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-9);
        dbRef.current = dbRef.current === null ? db : dbRef.current * 0.85 + db * 0.15;
        setTimeout(tick, 120);
      };
      tick();
    } catch {
      // meter is optional
    }
  };

  const pump = async () => {
    const canvas = document.createElement("canvas");
    const g = canvas.getContext("2d", { alpha: false });
    let quality = 0.6;
    let maxSide = MAX_SIDE;
    while (runningRef.current) {
      const t0 = performance.now();
      const v = videoRef.current;
      const s = sessionRef.current;
      if (!v || !s || !g || v.readyState < 2 || !v.videoWidth) {
        await new Promise((r) => setTimeout(r, 120));
        continue;
      }
      const scale = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
      const w = Math.round(v.videoWidth * scale);
      const h = Math.round(v.videoHeight * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      g.drawImage(v, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
      if (!blob || !runningRef.current) continue;

      const q = new URLSearchParams();
      const geo = geoRef.current;
      if (geo) {
        q.set("lat", geo.lat.toFixed(6));
        q.set("lng", geo.lng.toFixed(6));
        q.set("acc", String(Math.round(geo.acc)));
      }
      if (dbRef.current !== null) q.set("db", dbRef.current.toFixed(1));

      try {
        const res = await fetch(`${liveApi.pov(s.povId)}/frame?${q}`, {
          method: "POST",
          headers: { "x-pov-token": s.token, "Content-Type": "image/jpeg" },
          body: blob,
        });
        if (res.status === 404 || res.status === 403) {
          runningRef.current = false;
          setPhase("ended");
          await teardown(false);
          return;
        }
        if (res.ok) setAck((await res.json()) as FrameAck);
      } catch {
        // network hiccup: keep trying
      }

      // Adapt to slow uplinks: smaller, softer frames instead of a frozen stream.
      const took = performance.now() - t0;
      if (took > 700) {
        quality = Math.max(0.38, quality - 0.06);
        maxSide = Math.max(360, maxSide - 40);
      } else if (took < 250) {
        quality = Math.min(0.62, quality + 0.02);
        maxSide = Math.min(MAX_SIDE, maxSide + 20);
      }
      const wait = TARGET_FRAME_MS - (performance.now() - t0);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  };

  const start = async () => {
    setError(null);
    setPhase("starting");
    try {
      try {
        localStorage.setItem(LABEL_KEY, label.trim());
      } catch {
        // ignore
      }
      const stream = await openCamera(facing, true);
      streamRef.current = stream;
      const v = videoRef.current!;
      v.srcObject = stream;
      await v.play().catch(() => {});

      if (navigator.geolocation) {
        geoWatchRef.current = navigator.geolocation.watchPosition(
          (pos) => {
            geoRef.current = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy };
            setHasGps(true);
          },
          () => setHasGps(false),
          { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
        );
      }

      const res = await fetch(liveApi.pov(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          concertId: target.concertId,
          concertTitle: target.concertTitle ?? target.title,
          label: label.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Could not start the live.");
      sessionRef.current = data as StartPovResponse;

      try {
        const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock;
        wakeRef.current = (await wl?.request("screen")) ?? null;
      } catch {
        // optional
      }

      runningRef.current = true;
      startedAtRef.current = Date.now();
      setElapsed(0);
      startMeter(stream);
      setPhase("live");
      void pump();
      void refreshCatalog();
    } catch (err) {
      await teardown(true);
      const msg = err instanceof Error ? err.message : String(err);
      setError(
        /denied|NotAllowed|Permission/i.test(msg)
          ? "Camera permission was blocked. Allow the camera for this site and try again."
          : msg
      );
      setPhase("error");
    }
  };

  const flip = async () => {
    const next = facing === "environment" ? "user" : "environment";
    try {
      const fresh = await openCamera(next, false);
      const audio = streamRef.current?.getAudioTracks() ?? [];
      streamRef.current?.getVideoTracks().forEach((t) => t.stop());
      const merged = new MediaStream([...fresh.getVideoTracks(), ...audio]);
      streamRef.current = merged;
      if (videoRef.current) {
        videoRef.current.srcObject = merged;
        await videoRef.current.play().catch(() => {});
      }
      setFacing(next);
    } catch {
      // keep current camera
    }
  };

  const stop = async () => {
    await teardown(true);
    onClose();
  };

  const mmss = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  const dist = formatDistance(ack?.distanceM);
  const isLive = phase === "live";

  return (
    <div className="lc-fade-in fixed inset-0 z-[70] overflow-hidden bg-black text-[#F7F7F2]" role="dialog" aria-modal="true" aria-label="Go live" data-covers-scene>
      <video
        ref={videoRef}
        muted
        playsInline
        autoPlay
        className={`absolute inset-0 h-full w-full bg-black object-contain transition-opacity duration-300 ${isLive || phase === "starting" ? "opacity-100" : "opacity-0"} ${facing === "user" ? "-scale-x-100" : ""}`}
      />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/75" />

      {/* Top bar */}
      <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-4 pt-[max(1rem,env(safe-area-inset-top))]">
        <div className="flex items-center gap-2">
          {isLive ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF2A85] px-2.5 py-1 font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase text-[#07070A]">
                <span className="lc-dot h-1.5 w-1.5 rounded-full bg-[#07070A]" /> Live {mmss}
              </span>
              <span className="glass-overlay-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono-tech text-[10px] font-bold">
                <Eye className="h-3 w-3" /> {ack?.viewers ?? 0}
              </span>
            </>
          ) : (
            <span className="font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase text-[#FF2A85]">
              Go live · POV
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={stop}
          aria-label={isLive ? "End live" : "Close"}
          className="glass-overlay-pill flex h-10 w-10 items-center justify-center rounded-full cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {isLive && ack?.hottest && (
        <div className="lc-sheet-in absolute top-[max(4.5rem,calc(env(safe-area-inset-top)+3.5rem))] left-1/2 -translate-x-1/2 rounded-full bg-[#FF4D1C] px-4 py-2 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#07070A] shadow-[0_12px_34px_-8px_rgba(255,77,28,0.85)]">
          🔥 You&apos;re the hottest POV
        </div>
      )}

      {/* Ready / error card */}
      {(phase === "ready" || phase === "error" || phase === "ended") && (
        <div className="absolute inset-0 flex items-center justify-center p-5">
          <div className="glass-modal lc-sheet-in w-full max-w-sm rounded-[26px] p-5 text-center">
            <div className="font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase text-[#9CA3AF]">
              {phase === "ended" ? "Live ended" : "You're going live at"}
            </div>
            <h2 className="mt-1 truncate text-xl font-bold">{title}</h2>

            {!secure ? (
              <p className="mt-4 text-sm leading-relaxed text-[#D1D5DB]">
                Phones only allow the camera on secure (<b>https</b>) pages. Open EncoreCut through an https link
                (for example a Cloudflare tunnel) to go live. Watching POVs works everywhere.
              </p>
            ) : (
              <>
                <p className="mt-3 text-[13px] leading-relaxed text-[#9CA3AF]">
                  Fans on this concert&apos;s planet watch your POV. The fan closest to the stage is crowned{" "}
                  <span className="text-[#FF4D1C]">🔥 Hottest POV</span> automatically.
                </p>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value.slice(0, 28))}
                  placeholder="Your name (optional)"
                  className="mt-4 w-full rounded-full border border-white/15 bg-black/40 px-4 py-2.5 text-center text-sm outline-none placeholder:text-[#636878] focus:border-[#D9FF00]/60"
                />
                {error && <p className="mt-3 text-[12px] text-[#FF4D1C]">{error}</p>}
                <button
                  type="button"
                  onClick={start}
                  className="liquid-cta mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full px-5 py-3 text-[12px] font-bold tracking-[0.16em] uppercase cursor-pointer"
                >
                  <span className="h-2 w-2 rounded-full bg-[#FF2A85]" />
                  {phase === "ended" ? "Go live again" : "Start live"}
                </button>
                <p className="mt-3 font-mono-tech text-[9px] tracking-[0.14em] uppercase text-[#636878]">
                  Shares video only · location ranks distance to stage · sound stays on your phone
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {phase === "starting" && (
        <div className="absolute inset-0 flex items-center justify-center font-mono-tech text-[11px] tracking-[0.2em] uppercase text-[#D9FF00]">
          Connecting…
        </div>
      )}

      {/* Live bottom bar: flip · stop · distance */}
      {isLive && (
        <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-3 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <div className="max-w-full truncate text-sm font-semibold">{title}</div>
          <div className="flex items-center gap-1.5 font-mono-tech text-[10px] tracking-[0.14em] uppercase text-[#D1D5DB]">
            <MapPin className="h-3 w-3" />
            {dist ? `${dist} from stage` : hasGps ? "Locating stage…" : "No GPS — ranked by crowd sound"}
          </div>
          <div className="flex w-full max-w-xs items-center justify-between">
            <button
              type="button"
              onClick={flip}
              aria-label="Flip camera"
              className="glass-overlay-pill flex h-11 w-11 items-center justify-center rounded-full cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={stop}
              aria-label="End live"
              className="flex h-[68px] w-[68px] items-center justify-center rounded-full border-4 border-white/85 bg-[#FF2A85]/90 shadow-[0_0_40px_-6px_#FF2A85] cursor-pointer"
            >
              <span className="h-6 w-6 rounded-md bg-white" />
            </button>
            <span className="h-11 w-11" />
          </div>
        </div>
      )}
    </div>
  );
}
