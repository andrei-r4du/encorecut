"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Copy,
  RotateCcw,
  Save,
  Sliders,
  X,
} from "lucide-react";
import {
  DEFAULT_VISUAL_CONFIG,
  cloneVisualConfig,
  mergeVisualConfig,
  type PartialVisualConfig,
  type PerPlanetVisualOverride,
  type SolarEngineHandle,
  type SolarPerfStats,
  type VisualConfig,
} from "@/lib/graphics-engine/visual-config";
import type { DynamicPlanetDescriptor } from "@/lib/universe-assets";

type TunerTab = "renderer" | "star" | "lighting" | "planets" | "camera";

export interface VisualTunerOverlayProps {
  open: boolean;
  onClose: () => void;
  engineRef: React.MutableRefObject<SolarEngineHandle | null>;
  planets: DynamicPlanetDescriptor[];
}

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (next: number) => void;
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  unit = "",
  onChange,
}: SliderRowProps) {
  const decimals = step < 0.05 ? 2 : step < 0.5 ? 1 : 0;
  return (
    <label className="block space-y-1">
      <div className="flex items-center justify-between font-mono-tech text-[10px] tracking-[0.12em] uppercase">
        <span className="text-[#9CA3AF]">{label}</span>
        <span className="tabular-nums font-bold text-[#F7F7F2]">
          {value.toFixed(decimals)}
          {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/12 accent-[#D9FF00]"
      />
    </label>
  );
}

interface ColorRowProps {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}

function ColorRow({ label, value, onChange }: ColorRowProps) {
  const safeHex = /^#[0-9a-fA-F]{6}$/.test(value) ? value : "#05060B";
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="font-mono-tech text-[10px] tracking-[0.12em] uppercase text-[#9CA3AF]">
        {label}
      </span>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={safeHex}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-6 w-8 cursor-pointer rounded border border-white/20 bg-transparent p-0"
        />
        <span className="w-16 text-right font-mono-tech text-[10px] tabular-nums text-[#F7F7F2]">
          {safeHex.toUpperCase()}
        </span>
      </div>
    </div>
  );
}

const EMPTY_PERF: SolarPerfStats = {
  fps: 0,
  frameMs: 0,
  drawCalls: 0,
  tier: "high",
  dpr: 1,
  textures: 0,
  geometries: 0,
};

export function VisualTunerOverlay({
  open,
  onClose,
  engineRef,
  planets,
}: VisualTunerOverlayProps) {
  const [mounted, setMounted] = useState(false);
  const [activeTab, setActiveTab] = useState<TunerTab>("lighting");
  const [config, setConfig] = useState<VisualConfig>(() =>
    cloneVisualConfig(DEFAULT_VISUAL_CONFIG)
  );
  const [perf, setPerf] = useState<SolarPerfStats>(EMPTY_PERF);
  const [selectedPlanetId, setSelectedPlanetId] = useState<string>(
    () => planets[0]?.id ?? "capture"
  );
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "forbidden" | "error"
  >("idle");
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Keep selected planet synced when universe switches
  useEffect(() => {
    if (planets.length > 0 && !planets.some((p) => p.id === selectedPlanetId)) {
      setSelectedPlanetId(planets[0].id);
    }
  }, [planets, selectedPlanetId]);

  // Sync live engine state + start lightweight 250ms perf HUD poll only when open
  useEffect(() => {
    if (!open) return;
    const liveCfg = engineRef.current?.getVisualConfig();
    if (liveCfg) {
      setConfig(cloneVisualConfig(liveCfg));
    }
    const readPerf = () => {
      const stats = engineRef.current?.getPerfStats();
      if (stats) setPerf(stats);
    };
    readPerf();
    const timer = window.setInterval(readPerf, 250);
    return () => window.clearInterval(timer);
  }, [open, engineRef]);

  const applyPartial = useCallback(
    (partial: PartialVisualConfig) => {
      engineRef.current?.applyVisualConfig(partial);
      setConfig((prev) => {
        try {
          return mergeVisualConfig(prev, partial);
        } catch {
          return prev;
        }
      });
      setSaveState("idle");
      setSaveMsg(null);
    },
    [engineRef]
  );

  const handleReset = useCallback(() => {
    const fresh = cloneVisualConfig(DEFAULT_VISUAL_CONFIG);
    // Explicitly clear any per-planet overrides not in defaults
    const clearOverrides: Record<string, PerPlanetVisualOverride | null> = {};
    for (const id of Object.keys(config.planets.perPlanetOverrides)) {
      clearOverrides[id] = fresh.planets.perPlanetOverrides[id] ?? null;
    }
    engineRef.current?.applyVisualConfig({
      renderer: fresh.renderer,
      star: fresh.star,
      lighting: fresh.lighting,
      planets: {
        globalScale: fresh.planets.globalScale,
        fresnelIntensity: fresh.planets.fresnelIntensity,
        fresnelPower: fresh.planets.fresnelPower,
        ringBrightness: fresh.planets.ringBrightness,
        cloudSpeed: fresh.planets.cloudSpeed,
        orbitRingOpacity: fresh.planets.orbitRingOpacity,
        perPlanetOverrides: clearOverrides,
      },
      camera: fresh.camera,
    });
    setConfig(fresh);
    setSaveState("idle");
    setSaveMsg("Reset to defaults");
  }, [config.planets.perPlanetOverrides, engineRef]);

  const handleCopyJson = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setSaveMsg("Clipboard unavailable");
    }
  }, [config]);

  const handleSave = useCallback(async () => {
    setSaveState("saving");
    setSaveMsg(null);
    try {
      const res = await fetch("/api/dev/visual-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      if (res.status === 403) {
        setSaveState("forbidden");
        setSaveMsg("Dev-only save (403 in prod) — use Copy JSON");
        return;
      }
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setSaveState("error");
        setSaveMsg(errBody?.error ?? `Save failed (${res.status})`);
        return;
      }
      setSaveState("saved");
      setSaveMsg("Saved to visual-config.json");
      window.setTimeout(() => setSaveState("idle"), 2500);
    } catch {
      setSaveState("error");
      setSaveMsg("Network error saving config");
    }
  }, [config]);

  if (!open || !mounted) return null;

  const selectedPlanetDesc =
    planets.find((p) => p.id === selectedPlanetId) ?? planets[0] ?? null;
  const activeOverride: PerPlanetVisualOverride =
    config.planets.perPlanetOverrides[selectedPlanetId] ?? {};

  const updatePlanetOverride = (patch: Partial<PerPlanetVisualOverride>) => {
    applyPartial({
      planets: {
        perPlanetOverrides: {
          [selectedPlanetId]: {
            ...activeOverride,
            ...patch,
          },
        },
      },
    });
  };

  const clearPlanetOverride = () => {
    applyPartial({
      planets: {
        perPlanetOverrides: {
          [selectedPlanetId]: null,
        },
      },
    });
  };

  const fpsColor =
    perf.fps >= 55
      ? "text-[#D9FF00]"
      : perf.fps >= 40
        ? "text-[#FFD966]"
        : "text-[#FF2E54]";
  const drawColor =
    perf.drawCalls < 50 ? "text-[#00E5FF]" : "text-[#FF4D1C]";

  return createPortal(
    <aside
      role="region"
      aria-label="Live Visual Tuner"
      data-visual-tuner="true"
      style={{
        position: "fixed",
        top: 66,
        right: 14,
        zIndex: 9985,
        width: "min(352px, calc(100vw - 28px))",
        maxHeight: "calc(100vh - 96px)",
      }}
      className="pointer-events-auto flex flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#07080A]/92 text-[#F7F7F2] shadow-[0_24px_64px_rgba(0,0,0,0.85)] backdrop-blur-xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Sliders className="h-3.5 w-3.5 text-[#D9FF00]" />
          <span className="font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#F7F7F2]">
            Visual Tuner
          </span>
          <span className="rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono-tech text-[8px] tracking-[0.14em] uppercase text-[#9CA3AF]">
            Shift+V
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Visual Tuner"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-white/15 text-[#9CA3AF] transition-colors hover:border-[#D9FF00] hover:text-[#F7F7F2] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Live Perf HUD (250ms poll — zero per-frame React re-renders) */}
      <div
        data-tuner-perf-hud="true"
        className="grid grid-cols-4 gap-1.5 border-b border-white/10 bg-[#111318]/90 px-3 py-2 font-mono-tech"
      >
        <div>
          <div className="text-[8px] tracking-[0.14em] uppercase text-[#9CA3AF]">
            FPS
          </div>
          <div className={`text-xs font-bold tabular-nums ${fpsColor}`}>
            {perf.tier === "2d" ? "2D" : perf.fps}
          </div>
        </div>
        <div>
          <div className="text-[8px] tracking-[0.14em] uppercase text-[#9CA3AF]">
            Frame
          </div>
          <div className="text-xs font-bold tabular-nums text-[#F7F7F2]">
            {perf.tier === "2d" ? "0ms" : `${perf.frameMs.toFixed(1)}ms`}
          </div>
        </div>
        <div>
          <div className="text-[8px] tracking-[0.14em] uppercase text-[#9CA3AF]">
            Draws
          </div>
          <div className={`text-xs font-bold tabular-nums ${drawColor}`}>
            {perf.drawCalls}
          </div>
        </div>
        <div>
          <div className="text-[8px] tracking-[0.14em] uppercase text-[#9CA3AF]">
            Tier·Tex
          </div>
          <div className="truncate text-[10px] font-bold tabular-nums text-[#F7F7F2] uppercase">
            {perf.tier === "high"
              ? "HI"
              : perf.tier === "medium"
                ? "MED"
                : perf.tier === "low"
                  ? "LO"
                  : "2D"}
            ·{Number(perf.dpr.toFixed(1))}x·{perf.textures}T
          </div>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex items-center gap-1 border-b border-white/10 bg-[#0B0D12] px-2.5 py-1.5 font-mono-tech text-[9px] font-bold tracking-[0.12em] uppercase">
        {(
          [
            ["renderer", "Rend"],
            ["star", "Star"],
            ["lighting", "Light"],
            ["planets", "World"],
            ["camera", "Cam"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            data-tuner-tab={id}
            onClick={() => setActiveTab(id)}
            className={`flex-1 rounded-lg px-2 py-1 transition-colors cursor-pointer ${
              activeTab === id
                ? "bg-[#D9FF00] text-[#07080A]"
                : "text-[#9CA3AF] hover:bg-white/[0.06] hover:text-[#F7F7F2]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Sliders Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
        {activeTab === "renderer" && (
          <>
            <SliderRow
              label="Tone Exposure"
              value={config.renderer.exposure}
              min={0.5}
              max={2.4}
              step={0.05}
              onChange={(exposure) => applyPartial({ renderer: { exposure } })}
            />
            <ColorRow
              label="Space Background"
              value={config.renderer.backgroundHex}
              onChange={(backgroundHex) =>
                applyPartial({ renderer: { backgroundHex } })
              }
            />
            <div className="flex items-center justify-between border-t border-white/10 pt-2">
              <span className="font-mono-tech text-[10px] tracking-[0.12em] uppercase text-[#9CA3AF]">
                Selective Bloom (HIGH)
              </span>
              <button
                type="button"
                aria-pressed={config.renderer.bloomEnabled}
                onClick={() =>
                  applyPartial({
                    renderer: { bloomEnabled: !config.renderer.bloomEnabled },
                  })
                }
                className={`rounded-full px-2.5 py-0.5 font-mono-tech text-[9px] font-bold tracking-[0.14em] uppercase cursor-pointer ${
                  config.renderer.bloomEnabled
                    ? "bg-[#D9FF00] text-[#07080A]"
                    : "border border-white/20 text-[#9CA3AF]"
                }`}
              >
                {config.renderer.bloomEnabled ? "ON" : "OFF"}
              </button>
            </div>
            <SliderRow
              label="Bloom Strength"
              value={config.renderer.bloomStrength}
              min={0}
              max={1.2}
              step={0.02}
              onChange={(bloomStrength) =>
                applyPartial({ renderer: { bloomStrength } })
              }
            />
            <SliderRow
              label="Bloom Threshold"
              value={config.renderer.bloomThreshold}
              min={0.1}
              max={1.0}
              step={0.02}
              onChange={(bloomThreshold) =>
                applyPartial({ renderer: { bloomThreshold } })
              }
            />
            <SliderRow
              label="Bloom Radius"
              value={config.renderer.bloomRadius}
              min={0}
              max={1.2}
              step={0.02}
              onChange={(bloomRadius) =>
                applyPartial({ renderer: { bloomRadius } })
              }
            />
          </>
        )}

        {activeTab === "star" && (
          <>
            <SliderRow
              label="Core Brightness"
              value={config.star.coreBrightness}
              min={0.6}
              max={2.4}
              step={0.04}
              onChange={(coreBrightness) =>
                applyPartial({ star: { coreBrightness } })
              }
            />
            <SliderRow
              label="Inner Glow Scale"
              value={config.star.innerGlowScale}
              min={4}
              max={18}
              step={0.2}
              onChange={(innerGlowScale) =>
                applyPartial({ star: { innerGlowScale } })
              }
            />
            <SliderRow
              label="Inner Glow Opacity"
              value={config.star.innerGlowOpacity}
              min={0}
              max={1}
              step={0.02}
              onChange={(innerGlowOpacity) =>
                applyPartial({ star: { innerGlowOpacity } })
              }
            />
            <SliderRow
              label="Outer Wash Scale"
              value={config.star.outerGlowScale}
              min={8}
              max={32}
              step={0.4}
              onChange={(outerGlowScale) =>
                applyPartial({ star: { outerGlowScale } })
              }
            />
            <SliderRow
              label="Outer Wash Opacity"
              value={config.star.outerGlowOpacity}
              min={0}
              max={1}
              step={0.02}
              onChange={(outerGlowOpacity) =>
                applyPartial({ star: { outerGlowOpacity } })
              }
            />
            <SliderRow
              label="Stardust Brightness"
              value={config.star.dustBrightness}
              min={0}
              max={1}
              step={0.02}
              onChange={(dustBrightness) =>
                applyPartial({ star: { dustBrightness } })
              }
            />
            <SliderRow
              label="Stardust Density"
              value={config.star.dustCountScale}
              min={0}
              max={1.5}
              step={0.05}
              unit="x"
              onChange={(dustCountScale) =>
                applyPartial({ star: { dustCountScale } })
              }
            />
          </>
        )}

        {activeTab === "lighting" && (
          <>
            <SliderRow
              label="Star Point Light"
              value={config.lighting.starLightIntensity}
              min={1.0}
              max={10.0}
              step={0.1}
              onChange={(starLightIntensity) =>
                applyPartial({ lighting: { starLightIntensity } })
              }
            />
            <SliderRow
              label="Front Fill Light"
              value={config.lighting.frontFillIntensity}
              min={0}
              max={2.0}
              step={0.04}
              onChange={(frontFillIntensity) =>
                applyPartial({ lighting: { frontFillIntensity } })
              }
            />
            <SliderRow
              label="Ambient Light"
              value={config.lighting.ambientIntensity}
              min={0}
              max={1.5}
              step={0.02}
              onChange={(ambientIntensity) =>
                applyPartial({ lighting: { ambientIntensity } })
              }
            />
            <SliderRow
              label="Hemisphere Light"
              value={config.lighting.hemiIntensity}
              min={0}
              max={2.0}
              step={0.04}
              onChange={(hemiIntensity) =>
                applyPartial({ lighting: { hemiIntensity } })
              }
            />
            <SliderRow
              label="PMREM Env Intensity"
              value={config.lighting.envMapIntensity}
              min={0}
              max={2.5}
              step={0.05}
              unit="x"
              onChange={(envMapIntensity) =>
                applyPartial({ lighting: { envMapIntensity } })
              }
            />
          </>
        )}

        {activeTab === "planets" && (
          <>
            <SliderRow
              label="Global Planet Scale"
              value={config.planets.globalScale}
              min={0.6}
              max={1.6}
              step={0.02}
              unit="x"
              onChange={(globalScale) =>
                applyPartial({ planets: { globalScale } })
              }
            />
            <SliderRow
              label="Fresnel Rim Intensity"
              value={config.planets.fresnelIntensity}
              min={0}
              max={2.0}
              step={0.04}
              onChange={(fresnelIntensity) =>
                applyPartial({ planets: { fresnelIntensity } })
              }
            />
            <SliderRow
              label="Fresnel Rim Power"
              value={config.planets.fresnelPower}
              min={1.2}
              max={6.0}
              step={0.1}
              onChange={(fresnelPower) =>
                applyPartial({ planets: { fresnelPower } })
              }
            />
            <SliderRow
              label="Ring Brightness"
              value={config.planets.ringBrightness}
              min={0}
              max={1.5}
              step={0.04}
              onChange={(ringBrightness) =>
                applyPartial({ planets: { ringBrightness } })
              }
            />
            <SliderRow
              label="Cloud Drift Speed"
              value={config.planets.cloudSpeed}
              min={0}
              max={3.0}
              step={0.1}
              unit="x"
              onChange={(cloudSpeed) =>
                applyPartial({ planets: { cloudSpeed } })
              }
            />
            <SliderRow
              label="Orbit Ring Opacity"
              value={config.planets.orbitRingOpacity}
              min={0.05}
              max={0.85}
              step={0.02}
              onChange={(orbitRingOpacity) =>
                applyPartial({ planets: { orbitRingOpacity } })
              }
            />

            {/* Per-Planet Override Block */}
            {planets.length > 0 && (
              <div className="space-y-2.5 border-t border-white/10 pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tech text-[9px] font-bold tracking-[0.16em] uppercase text-[#00E5FF]">
                    Per-Planet Override
                  </span>
                  {Object.keys(activeOverride).length > 0 && (
                    <button
                      type="button"
                      onClick={clearPlanetOverride}
                      className="font-mono-tech text-[9px] tracking-[0.12em] uppercase text-[#FF4D1C] hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <select
                  value={selectedPlanetId}
                  onChange={(e) => setSelectedPlanetId(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[#111318] px-2.5 py-1.5 font-mono-tech text-[10px] font-semibold tracking-[0.1em] uppercase text-[#F7F7F2]"
                >
                  {planets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} {p.label}
                    </option>
                  ))}
                </select>
                <SliderRow
                  label="Planet Scale"
                  value={activeOverride.scale ?? 1.0}
                  min={0.6}
                  max={1.8}
                  step={0.04}
                  unit="x"
                  onChange={(scale) => updatePlanetOverride({ scale })}
                />
                <SliderRow
                  label="Atmo Fresnel"
                  value={
                    activeOverride.fresnelIntensity ??
                    config.planets.fresnelIntensity
                  }
                  min={0}
                  max={2.2}
                  step={0.05}
                  onChange={(fresnelIntensity) =>
                    updatePlanetOverride({ fresnelIntensity })
                  }
                />
                {selectedPlanetDesc?.hasRings && (
                  <SliderRow
                    label="Ring Emissive"
                    value={
                      activeOverride.ringBrightness ??
                      config.planets.ringBrightness
                    }
                    min={0}
                    max={1.6}
                    step={0.04}
                    onChange={(ringBrightness) =>
                      updatePlanetOverride({ ringBrightness })
                    }
                  />
                )}
                <ColorRow
                  label="Atmosphere Color"
                  value={
                    activeOverride.atmosphereColor ??
                    selectedPlanetDesc?.atmosphereColor ??
                    "#5EB6FF"
                  }
                  onChange={(atmosphereColor) =>
                    updatePlanetOverride({ atmosphereColor })
                  }
                />
                <ColorRow
                  label="Orbit Ring Accent"
                  value={
                    activeOverride.accentColor ??
                    selectedPlanetDesc?.accent ??
                    "#D9FF00"
                  }
                  onChange={(accentColor) =>
                    updatePlanetOverride({ accentColor })
                  }
                />
              </div>
            )}
          </>
        )}

        {activeTab === "camera" && (
          <>
            <SliderRow
              label="Field of View"
              value={config.camera.fov}
              min={28}
              max={68}
              step={1}
              unit="°"
              onChange={(fov) => applyPartial({ camera: { fov } })}
            />
            <SliderRow
              label="Overview Distance"
              value={config.camera.overviewDistance}
              min={24}
              max={58}
              step={0.5}
              onChange={(overviewDistance) =>
                applyPartial({ camera: { overviewDistance } })
              }
            />
            <SliderRow
              label="Camera Damping"
              value={config.camera.dampingFactor}
              min={1.5}
              max={12.0}
              step={0.2}
              onChange={(dampingFactor) =>
                applyPartial({ camera: { dampingFactor } })
              }
            />
            <SliderRow
              label="Orbit Speed"
              value={config.camera.orbitSpeedMultiplier}
              min={0}
              max={3.0}
              step={0.05}
              unit="x"
              onChange={(orbitSpeedMultiplier) =>
                applyPartial({ camera: { orbitSpeedMultiplier } })
              }
            />
          </>
        )}
      </div>

      {/* Status + Action Footer */}
      <div className="space-y-2 border-t border-white/10 bg-[#0B0D12] px-3 py-2.5">
        {saveMsg && (
          <div
            className={`font-mono-tech text-[9px] tracking-[0.12em] uppercase ${
              saveState === "saved"
                ? "text-[#D9FF00]"
                : saveState === "forbidden"
                  ? "text-[#00E5FF]"
                  : saveState === "error"
                    ? "text-[#FF2E54]"
                    : "text-[#9CA3AF]"
            }`}
          >
            {saveMsg}
          </div>
        )}
        <div className="flex items-center gap-1.5 font-mono-tech text-[9px] font-bold tracking-[0.12em] uppercase">
          <button
            type="button"
            data-tuner-reset="true"
            onClick={handleReset}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1.5 text-[#9CA3AF] transition-colors hover:border-white/35 hover:text-[#F7F7F2] cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            data-tuner-copy="true"
            onClick={handleCopyJson}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1.5 text-[#9CA3AF] transition-colors hover:border-[#00E5FF] hover:text-[#00E5FF] cursor-pointer"
          >
            {copied ? (
              <Check className="h-3 w-3 text-[#D9FF00]" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            type="button"
            data-tuner-save="true"
            disabled={saveState === "saving"}
            onClick={handleSave}
            className="ml-auto inline-flex items-center gap-1 rounded-lg bg-[#D9FF00] px-2.5 py-1.5 text-[#07080A] transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-3 w-3" />
            <span>{saveState === "saving" ? "Saving..." : "Save JSON"}</span>
          </button>
        </div>
      </div>
    </aside>,
    document.body
  );
}
