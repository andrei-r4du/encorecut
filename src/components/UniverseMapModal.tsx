"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  Compass,
  Globe2,
  Minus,
  Orbit,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  getPlanetSpriteUrl,
  getPlanetSummary,
  importanceAccentColor,
  type ManifestPlanetEntry,
  type ManifestUniverseEntry,
  type MultiverseManifest,
} from "@/lib/universe-assets";

export type UniverseMapTab = "system" | "multiverse";

export interface UniverseMapModalProps {
  open: boolean;
  initialTab?: UniverseMapTab;
  manifest: MultiverseManifest | null;
  activeUniverseId: string;
  activePlanetId: string | null;
  activeMoonId: string | null;
  onClose: () => void;
  onSelectPlanet: (planetId: string) => void;
  onSelectMoon: (planetId: string, moonId: string) => void;
  onWarpToUniverse: (universeId: string, targetPlanetId?: string | null) => void;
}

const IMPORTANCE_SPRITE_PX: Record<"primary" | "secondary" | "utility", number> = {
  primary: 54,
  secondary: 44,
  utility: 36,
};

export function UniverseMapModal({
  open,
  initialTab = "system",
  manifest,
  activeUniverseId,
  activePlanetId,
  activeMoonId,
  onClose,
  onSelectPlanet,
  onSelectMoon,
  onWarpToUniverse,
}: UniverseMapModalProps) {
  const [tab, setTab] = useState<UniverseMapTab>(initialTab);
  const [hoveredPlanetId, setHoveredPlanetId] = useState<string | null>(null);
  const [mvZoom, setMvZoom] = useState(1);
  const [mvPan, setMvPan] = useState({ x: 0, y: 0 });
  const [dragOrigin, setDragOrigin] = useState<{
    x: number;
    y: number;
    px: number;
    py: number;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setHoveredPlanetId(null);
      setMvZoom(1);
      setMvPan({ x: 0, y: 0 });
    }
  }, [open, initialTab]);

  const activeUniverse: ManifestUniverseEntry | null = useMemo(() => {
    if (!manifest) return null;
    return (
      manifest.universes.find((u) => u.id === activeUniverseId) ??
      manifest.universes[0] ??
      null
    );
  }, [manifest, activeUniverseId]);

  const inspectedPlanet: ManifestPlanetEntry | null = useMemo(() => {
    if (!activeUniverse) return null;
    const id = hoveredPlanetId ?? activePlanetId ?? activeUniverse.planets[0]?.id;
    return (
      activeUniverse.planets.find((p) => p.id === id) ??
      activeUniverse.planets[0] ??
      null
    );
  }, [activeUniverse, hoveredPlanetId, activePlanetId]);

  // Normalized 2D coordinates for planets in the System Map (percentage coordinates 0..100)
  const systemNodes = useMemo(() => {
    if (!activeUniverse) return [];
    const maxOrbit = Math.max(
      10,
      ...activeUniverse.planets.map((p) => p.orbitRadius)
    );
    return activeUniverse.planets.map((planet, idx) => {
      const rPct = 14 + (planet.orbitRadius / maxOrbit) * 32; // 14%..46% radius from center (50, 50)
      const angleRad = (planet.orbitAngle * Math.PI) / 180;
      const xPct = 50 + Math.cos(angleRad) * rPct;
      const yPct = 50 + Math.sin(angleRad) * rPct;
      return {
        planet,
        index: idx,
        code: String(idx + 1).padStart(2, "0"),
        rPct,
        xPct,
        yPct,
        accent: importanceAccentColor(planet.importance),
        spritePx: IMPORTANCE_SPRITE_PX[planet.importance],
      };
    });
  }, [activeUniverse]);

  // Normalized constellation positions for all universes in Multiverse Map
  const constellationNodes = useMemo(() => {
    if (!manifest || manifest.universes.length === 0) return [];
    const xs = manifest.universes.map((u) => u.position.x);
    const ys = manifest.universes.map((u) => u.position.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);

    return manifest.universes.map((u, idx) => {
      const nx = Math.abs(maxX - minX) < 1e-4 ? 0.5 : (u.position.x - minX) / spanX;
      const ny = Math.abs(maxY - minY) < 1e-4 ? 0.5 : (u.position.y - minY) / spanY;
      // Clean well-padded constellation layout in 1000x580 viewBox so corridor labels stay unobstructed
      const x = 165 + nx * 670;
      const y = 132 + (1 - ny) * 325;
      return {
        universe: u,
        idx,
        x,
        y,
        xPct: (x / 1000) * 100,
        yPct: (y / 580) * 100,
      };
    });
  }, [manifest]);

  const universePosById = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    for (const node of constellationNodes) {
      map.set(node.universe.id, { x: node.x, y: node.y });
    }
    return map;
  }, [constellationNodes]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="2D System & Multiverse Tactical Star-Chart"
      data-universe-map-modal="true"
      style={{ position: "fixed", inset: 0, zIndex: 9990 }}
      className="flex flex-col overflow-hidden bg-[#07070A]/96 text-[#F7F7F2] backdrop-blur-2xl"
    >
      {/* Top Tactical Header Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3 sm:px-6 sm:py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-[#D9FF00]" />
            <span className="font-mono-tech text-[11px] font-bold tracking-[0.22em] uppercase text-[#F7F7F2] sm:text-xs">
              TACTICAL STAR-CHART
            </span>
          </div>
          {activeUniverse && (
            <span className="hidden border-l border-white/15 pl-3 font-mono-tech text-[10px] tracking-[0.18em] uppercase text-[#00E5FF] sm:inline">
              {activeUniverse.name} · {activeUniverse.planets.length} WORLDS
            </span>
          )}
        </div>

        {/* Instant Tab Switcher: SYSTEM MAP | MULTIVERSE MAP */}
        <div className="flex items-center gap-2 sm:gap-3">
          <div
            role="tablist"
            aria-label="Map View Mode"
            className="inline-flex items-center rounded-full border border-white/15 bg-white/[0.04] p-0.5 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "system"}
              data-map-tab="system"
              onClick={() => setTab("system")}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors cursor-pointer ${
                tab === "system"
                  ? "bg-[#D9FF00] text-[#07070A]"
                  : "text-[#9CA3AF] hover:text-[#F7F7F2]"
              }`}
            >
              <Orbit className="h-3.5 w-3.5" />
              <span>System Map</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "multiverse"}
              data-map-tab="multiverse"
              onClick={() => setTab("multiverse")}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors cursor-pointer ${
                tab === "multiverse"
                  ? "bg-[#00E5FF] text-[#07070A]"
                  : "text-[#9CA3AF] hover:text-[#F7F7F2]"
              }`}
            >
              <Globe2 className="h-3.5 w-3.5" />
              <span>Multiverse ({manifest?.universes.length ?? 0})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            data-map-close="true"
            aria-label="Close Tactical Map"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase text-[#F7F7F2] transition-colors hover:border-[#D9FF00] hover:text-[#D9FF00] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">ESC</span>
          </button>
        </div>
      </header>

      {/* Main Tactical Viewport */}
      {!manifest || !activeUniverse ? (
        <div className="flex flex-1 items-center justify-center font-mono-tech text-xs tracking-[0.2em] uppercase text-[#9CA3AF]">
          Loading multiverse star-chart...
        </div>
      ) : tab === "system" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          {/* Interactive 2D Concentric Orbital Chart */}
          <div className="relative flex min-h-[340px] flex-1 items-center justify-center overflow-hidden p-4 sm:min-h-[460px] sm:p-8">
            <div className="relative aspect-square w-full max-w-[540px] select-none">
              {/* Hairline Orbital SVG Rings & Radar Crosshairs */}
              <svg
                viewBox="0 0 100 100"
                className="pointer-events-none h-full w-full"
                aria-hidden="true"
              >
                <defs>
                  <radialGradient id="mapStarCore" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#F7F7F2" stopOpacity="1" />
                    <stop offset="38%" stopColor={activeUniverse.accentColor || "#D9FF00"} stopOpacity="0.48" />
                    <stop offset="100%" stopColor="#07070A" stopOpacity="0" />
                  </radialGradient>
                </defs>
                {/* Crosshairs & Outer Compass Ring */}
                <line
                  x1="4"
                  y1="50"
                  x2="96"
                  y2="50"
                  stroke="#F7F7F2"
                  strokeOpacity="0.08"
                  strokeWidth="0.2"
                  strokeDasharray="1 1.5"
                />
                <line
                  x1="50"
                  y1="4"
                  x2="50"
                  y2="96"
                  stroke="#F7F7F2"
                  strokeOpacity="0.08"
                  strokeWidth="0.2"
                  strokeDasharray="1 1.5"
                />
                <circle
                  cx="50"
                  cy="50"
                  r="48.5"
                  fill="none"
                  stroke="#F7F7F2"
                  strokeOpacity="0.1"
                  strokeWidth="0.2"
                />

                {/* Concentric Planet Orbit Tracks */}
                {systemNodes.map((n) => {
                  const isFocused =
                    hoveredPlanetId === n.planet.id ||
                    activePlanetId === n.planet.id;
                  return (
                    <circle
                      key={n.planet.id}
                      cx="50"
                      cy="50"
                      r={n.rPct}
                      fill="none"
                      stroke={n.accent}
                      strokeOpacity={isFocused ? 0.58 : 0.2}
                      strokeWidth={isFocused ? 0.35 : 0.22}
                      strokeDasharray={
                        n.planet.importance === "primary"
                          ? undefined
                          : n.planet.importance === "secondary"
                            ? "1.4 1.1"
                            : "0.7 1.2"
                      }
                    />
                  );
                })}

                {/* Central Star */}
                <circle cx="50" cy="50" r="8.5" fill="url(#mapStarCore)" />
                <circle cx="50" cy="50" r="2.2" fill="#F7F7F2" />
              </svg>

              {/* Central Star Label */}
              <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 translate-y-4 text-center font-mono-tech text-[8px] font-bold tracking-[0.22em] uppercase text-[#D9FF00]/80 sm:text-[9px]">
                {activeUniverse.name}
              </div>

              {/* Interactive Planet Sprite Nodes */}
              {systemNodes.map((n) => {
                const isSelected = activePlanetId === n.planet.id;
                const isHovered = hoveredPlanetId === n.planet.id;
                return (
                  <div
                    key={n.planet.id}
                    style={{
                      left: `${n.xPct}%`,
                      top: `${n.yPct}%`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                  >
                    <button
                      type="button"
                      data-map-planet={n.planet.id}
                      onMouseEnter={() => setHoveredPlanetId(n.planet.id)}
                      onFocus={() => setHoveredPlanetId(n.planet.id)}
                      onClick={() => {
                        onSelectPlanet(n.planet.id);
                        onClose();
                      }}
                      className="group relative flex flex-col items-center cursor-pointer focus:outline-none"
                    >
                      <span
                        className="relative flex items-center justify-center rounded-full transition-transform duration-200 group-hover:scale-115"
                        style={{
                          width: `${n.spritePx}px`,
                          height: `${n.spritePx}px`,
                          boxShadow:
                            isSelected || isHovered
                              ? `0 0 0 1.5px ${n.accent}, 0 0 22px ${n.accent}55`
                              : undefined,
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={
                            n.planet.sprite ||
                            getPlanetSpriteUrl(n.planet.id, activeUniverse.id)
                          }
                          alt={n.planet.name}
                          width={n.spritePx}
                          height={n.spritePx}
                          className="h-full w-full object-contain drop-shadow-[0_4px_14px_rgba(0,0,0,0.85)]"
                        />
                      </span>
                      <span
                        className="mt-1 whitespace-nowrap font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase sm:text-[10px]"
                        style={{
                          color: isSelected || isHovered ? "#FFFFFF" : "#F7F7F2",
                          textShadow:
                            "0 1px 4px rgba(7,7,10,0.98), 0 0 12px rgba(7,7,10,0.95)",
                        }}
                      >
                        <span style={{ color: n.accent }}>{n.code}</span>{" "}
                        {n.planet.name}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right / Bottom Tactical Planet Directory & Telemetry Inspector */}
          <aside className="flex w-full shrink-0 flex-col border-t border-white/10 bg-[#0A0C12]/80 md:w-[390px] md:border-t-0 md:border-l">
            {/* Active / Hovered Planet Telemetry Card */}
            {inspectedPlanet && (
              <div className="border-b border-white/10 px-5 py-4">
                <div className="flex items-center gap-3.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={
                      inspectedPlanet.sprite ||
                      getPlanetSpriteUrl(inspectedPlanet.id, activeUniverse.id)
                    }
                    alt={inspectedPlanet.name}
                    width={52}
                    height={52}
                    className="h-13 w-13 shrink-0 object-contain"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono-tech text-[9px] font-bold tracking-[0.16em] uppercase">
                      <span
                        style={{
                          color: importanceAccentColor(inspectedPlanet.importance),
                        }}
                      >
                        {inspectedPlanet.importance}
                      </span>
                      <span className="text-white/25">·</span>
                      <span className="text-[#00E5FF]">
                        {inspectedPlanet.bodyClass}
                      </span>
                      <span className="text-white/25">·</span>
                      <span className="text-[#9CA3AF]">
                        {inspectedPlanet.styleMode}
                      </span>
                    </div>
                    <h3 className="mt-0.5 truncate text-base font-bold tracking-tight uppercase text-[#F7F7F2]">
                      {inspectedPlanet.name}
                    </h3>
                    <p className="mt-0.5 text-xs leading-snug text-[#9CA3AF]">
                      {getPlanetSummary(inspectedPlanet)}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* 1-Tap Planet & Orbiting Moon Jump List (Ideal for 390px Mobile & Keyboard) */}
            <div className="flex-1 space-y-1.5 overflow-y-auto px-4 py-3.5">
              <div className="px-1 font-mono-tech text-[9px] font-bold tracking-[0.2em] uppercase text-[#9CA3AF]">
                1-CLICK PLANET &amp; MOON JUMP
              </div>
              {systemNodes.map((n) => {
                const isActive = activePlanetId === n.planet.id;
                return (
                  <div
                    key={n.planet.id}
                    onMouseEnter={() => setHoveredPlanetId(n.planet.id)}
                    className={`rounded-xl border px-3 py-2.5 transition-colors ${
                      isActive
                        ? "border-[#D9FF00]/50 bg-[#D9FF00]/[0.07]"
                        : "border-white/8 bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]"
                    }`}
                  >
                    <button
                      type="button"
                      data-map-list-planet={n.planet.id}
                      onClick={() => {
                        onSelectPlanet(n.planet.id);
                        onClose();
                      }}
                      className="flex w-full items-center gap-3 text-left cursor-pointer"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={
                          n.planet.sprite ||
                          getPlanetSpriteUrl(n.planet.id, activeUniverse.id)
                        }
                        alt=""
                        width={28}
                        height={28}
                        className="h-7 w-7 shrink-0 object-contain"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="font-mono-tech text-[10px] font-bold"
                            style={{ color: n.accent }}
                          >
                            {n.code}
                          </span>
                          <span className="truncate text-xs font-bold tracking-[0.1em] uppercase text-[#F7F7F2]">
                            {n.planet.name}
                          </span>
                        </div>
                        <div className="font-mono-tech text-[9px] uppercase text-[#9CA3AF]">
                          {n.planet.bodyClass} · {n.planet.importance}
                          {n.planet.hasRings ? " · ringed" : ""}
                        </div>
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]" />
                    </button>

                    {/* Orbiting Moon Quick-Jump Pills */}
                    {n.planet.moons.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5 pl-10">
                        {n.planet.moons.map((m) => {
                          const isMoonActive =
                            isActive && activeMoonId === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              data-map-moon={`${n.planet.id}:${m.id}`}
                              onClick={() => {
                                onSelectMoon(n.planet.id, m.id);
                                onClose();
                              }}
                              className={`rounded-full border px-2.5 py-0.5 font-mono-tech text-[9px] font-semibold tracking-[0.1em] uppercase transition-colors cursor-pointer ${
                                isMoonActive
                                  ? "border-[#D9FF00] bg-[#D9FF00] text-[#07070A]"
                                  : "border-white/15 bg-black/40 text-[#D1D5DB] hover:border-[#00E5FF] hover:text-[#00E5FF]"
                              }`}
                            >
                              {m.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      ) : (
        /* ====================================================================
           MULTIVERSE CONSTELLATION GRAPH (PAN/ZOOM + WARP TRANSITIONS)
           ==================================================================== */
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Desktop / Tablet Interactive Pan-Zoom Constellation Canvas */}
          <div
            className="relative flex-1 overflow-hidden touch-none"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest("button")) return;
              setDragOrigin({
                x: e.clientX,
                y: e.clientY,
                px: mvPan.x,
                py: mvPan.y,
              });
            }}
            onPointerMove={(e) => {
              if (!dragOrigin) return;
              setMvPan({
                x: Math.max(-240, Math.min(240, dragOrigin.px + (e.clientX - dragOrigin.x))),
                y: Math.max(-180, Math.min(180, dragOrigin.py + (e.clientY - dragOrigin.y))),
              });
            }}
            onPointerUp={() => setDragOrigin(null)}
            onPointerCancel={() => setDragOrigin(null)}
          >
            {/* Subtle Pan/Zoom HUD Controls */}
            <div className="pointer-events-auto absolute top-3 right-4 z-20 hidden items-center gap-1 rounded-full border border-white/15 bg-[#07070A]/85 p-1 backdrop-blur-md sm:inline-flex">
              <button
                type="button"
                aria-label="Zoom out multiverse map"
                onClick={() => setMvZoom((z) => Math.max(0.75, +(z - 0.15).toFixed(2)))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[#9CA3AF] hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 font-mono-tech text-[10px] text-[#9CA3AF]">
                {Math.round(mvZoom * 100)}%
              </span>
              <button
                type="button"
                aria-label="Zoom in multiverse map"
                onClick={() => setMvZoom((z) => Math.min(1.5, +(z + 0.15).toFixed(2)))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[#9CA3AF] hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Reset multiverse map view"
                onClick={() => {
                  setMvZoom(1);
                  setMvPan({ x: 0, y: 0 });
                }}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[#9CA3AF] hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>

            {/* Responsive Desktop Constellation Graph */}
            <div className="hidden h-full w-full items-center justify-center p-6 md:flex">
              <div
                className="relative aspect-[1000/580] w-full max-w-[1040px]"
                style={{
                  transform: `translate3d(${mvPan.x}px, ${mvPan.y}px, 0) scale(${mvZoom})`,
                  transition: dragOrigin ? "none" : "transform 180ms ease-out",
                }}
              >
                <svg
                  viewBox="0 0 1000 580"
                  className="pointer-events-none h-full w-full"
                  aria-hidden="true"
                >
                  {/* Curved Warp Corridors */}
                  {(manifest.connections ?? []).map((conn, ci) => {
                    const p1 = universePosById.get(conn.fromUniverse);
                    const p2 = universePosById.get(conn.toUniverse);
                    if (!p1 || !p2) return null;
                    const mx = (p1.x + p2.x) * 0.5;
                    const my = (p1.y + p2.y) * 0.5;
                    const dx = p2.x - p1.x;
                    const dy = p2.y - p1.y;
                    const dist = Math.max(1, Math.hypot(dx, dy));
                    const bend = ci % 2 === 0 ? 44 : -44;
                    const cpx = mx - (dy / dist) * bend;
                    const cpy = my + (dx / dist) * bend;
                    const lx = 0.25 * p1.x + 0.5 * cpx + 0.25 * p2.x;
                    const ly = 0.25 * p1.y + 0.5 * cpy + 0.25 * p2.y;
                    const col = conn.color || "#00E5FF";

                    return (
                      <g key={conn.id}>
                        <path
                          d={`M ${p1.x} ${p1.y} Q ${cpx} ${cpy} ${p2.x} ${p2.y}`}
                          fill="none"
                          stroke={col}
                          strokeOpacity="0.2"
                          strokeWidth="6"
                        />
                        <path
                          d={`M ${p1.x} ${p1.y} Q ${cpx} ${cpy} ${p2.x} ${p2.y}`}
                          fill="none"
                          stroke={col}
                          strokeOpacity="0.88"
                          strokeWidth="1.6"
                          strokeDasharray="7 5"
                        />
                        <rect
                          x={lx - 96}
                          y={ly - 11}
                          width="192"
                          height="20"
                          rx="10"
                          fill="#07070A"
                          stroke={col}
                          strokeOpacity="0.55"
                          strokeWidth="0.9"
                        />
                        <text
                          x={lx}
                          y={ly + 2.5}
                          fill={col}
                          fontSize="8.5"
                          fontFamily="monospace"
                          fontWeight="bold"
                          textAnchor="middle"
                        >
                          {conn.label}
                        </text>
                      </g>
                    );
                  })}
                </svg>

                {/* Interactive Universe Nodes */}
                {constellationNodes.map((node) => {
                  const u = node.universe;
                  const isCurrent = u.id === activeUniverseId;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      data-map-universe={u.id}
                      onClick={() => {
                        onWarpToUniverse(u.id, null);
                        onClose();
                      }}
                      style={{
                        left: `${node.xPct}%`,
                        top: `${node.yPct}%`,
                      }}
                      className={`group absolute w-[248px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border p-4 text-left backdrop-blur-xl transition-all hover:scale-[1.03] cursor-pointer ${
                        isCurrent
                          ? "border-[#D9FF00]/80 bg-[#0D1018]/92 shadow-[0_0_32px_rgba(217,255,0,0.16)]"
                          : "border-white/15 bg-[#0A0C13]/90 hover:border-[#00E5FF]/80 hover:shadow-[0_0_28px_rgba(0,229,255,0.18)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="font-mono-tech text-[9px] font-bold tracking-[0.18em] uppercase"
                          style={{ color: isCurrent ? "#D9FF00" : u.accentColor || "#00E5FF" }}
                        >
                          {isCurrent ? "ACTIVE UNIVERSE" : u.role.toUpperCase()}
                        </span>
                        <span className="font-mono-tech text-[9px] uppercase text-[#9CA3AF]">
                          {u.planets.length} WORLDS
                        </span>
                      </div>
                      <div className="mt-1 text-sm font-bold tracking-[0.12em] uppercase text-[#F7F7F2]">
                        {u.name}
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-[#9CA3AF]">
                        {u.subtitle}
                      </p>

                      {/* Mini Pre-Rendered 2D Planet Sprite Strip */}
                      <div className="mt-3 flex items-center gap-1.5">
                        {u.planets.map((p) => (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            key={p.id}
                            src={p.sprite || getPlanetSpriteUrl(p.id, u.id)}
                            alt={p.name}
                            title={p.name}
                            width={30}
                            height={30}
                            className="h-7 w-7 rounded-full object-contain"
                          />
                        ))}
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2 font-mono-tech text-[9px] font-bold tracking-[0.16em] uppercase">
                        <span className="text-[#9CA3AF]">SEED {u.seed}</span>
                        <span
                          className={
                            isCurrent
                              ? "text-[#D9FF00]"
                              : "text-[#00E5FF] group-hover:translate-x-0.5 transition-transform"
                          }
                        >
                          {isCurrent ? "VIEW SYSTEM →" : "WARP JUMP →"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Clean Mobile 390px Multiverse Constellation Stack */}
            <div className="flex h-full flex-col gap-3 overflow-y-auto p-4 md:hidden">
              <div className="font-mono-tech text-[9px] font-bold tracking-[0.2em] uppercase text-[#9CA3AF]">
                SELECT UNIVERSE TO WARP JUMP
              </div>
              {manifest.universes.map((u) => {
                const isCurrent = u.id === activeUniverseId;
                const linkedCorridors = (manifest.connections ?? []).filter(
                  (c) => c.fromUniverse === u.id || c.toUniverse === u.id
                );
                return (
                  <button
                    key={u.id}
                    type="button"
                    data-map-universe-mobile={u.id}
                    onClick={() => {
                      onWarpToUniverse(u.id, null);
                      onClose();
                    }}
                    className={`rounded-2xl border p-4 text-left transition-colors cursor-pointer ${
                      isCurrent
                        ? "border-[#D9FF00]/70 bg-[#D9FF00]/[0.07]"
                        : "border-white/12 bg-white/[0.03] hover:border-[#00E5FF]/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-1.5 font-mono-tech text-[9px] font-bold tracking-[0.16em] uppercase"
                        style={{ color: isCurrent ? "#D9FF00" : "#00E5FF" }}
                      >
                        <Sparkles className="h-3 w-3" />
                        {isCurrent ? "ACTIVE" : u.role}
                      </span>
                      <span className="font-mono-tech text-[9px] uppercase text-[#9CA3AF]">
                        {u.planets.length} PLANETS
                      </span>
                    </div>
                    <div className="mt-1 text-base font-bold tracking-[0.1em] uppercase text-[#F7F7F2]">
                      {u.name}
                    </div>
                    <p className="mt-0.5 text-xs text-[#9CA3AF]">{u.subtitle}</p>
                    <div className="mt-3 flex items-center gap-2">
                      {u.planets.map((p) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={p.id}
                          src={p.sprite || getPlanetSpriteUrl(p.id, u.id)}
                          alt={p.name}
                          width={32}
                          height={32}
                          className="h-8 w-8 object-contain"
                        />
                      ))}
                    </div>
                    {linkedCorridors.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-white/10 pt-2">
                        {linkedCorridors.map((c) => (
                          <span
                            key={c.id}
                            className="font-mono-tech text-[8px] tracking-[0.12em] uppercase text-[#00E5FF]/85"
                          >
                            {c.label}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
}
