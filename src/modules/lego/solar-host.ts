"use client";

/**
 * EncoreCut LEGO host — the only contract between the core 3D Solar System
 * (SolarSystemNav) and optional modules under src/modules/*.
 *
 * The core calls exactly four things (each injected line is tagged `// @lego`
 * by src/modules/lego/install.mjs, so it can be re-applied after any git pull):
 *   const legoSolar = mountSolarPlugins({...})   once, after the sun exists
 *   legoSolar.update(nowMs)                      once per rendered frame
 *   legoSolar.handleTap(x, y, isTouch)           on a canvas tap (true = consumed)
 *   legoSolar.dispose()                          on unmount
 */
import type * as THREE from "three";
import { SOLAR_PLUGINS } from "@/modules/lego/installed";

export interface SolarPluginContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Element that holds the WebGL canvas (its parent is the fixed scene root). */
  container: HTMLElement;
  getActivePlanet: () => string | null;
  getActiveMoon: () => string | null;
}

export interface SolarPluginInstance {
  update: (nowMs: number) => void;
  /** Return true when the tap hit something this plugin owns. */
  handleTap?: (clientX: number, clientY: number, isTouch: boolean) => boolean;
  dispose: () => void;
}

export interface SolarPlugin {
  id: string;
  mount: (ctx: SolarPluginContext) => SolarPluginInstance;
}

export interface MountedSolarPlugins {
  update: (nowMs: number) => void;
  handleTap: (clientX: number, clientY: number, isTouch: boolean) => boolean;
  dispose: () => void;
}

export function mountSolarPlugins(ctx: SolarPluginContext): MountedSolarPlugins {
  const instances: SolarPluginInstance[] = [];
  for (const plugin of SOLAR_PLUGINS) {
    try {
      instances.push(plugin.mount(ctx));
    } catch (err) {
      // A broken module must never take the core scene down.
      console.warn(`[lego] solar plugin "${plugin.id}" failed to mount`, err);
    }
  }

  return {
    update(nowMs) {
      for (const inst of instances) {
        try {
          inst.update(nowMs);
        } catch {
          // Ignore per-frame plugin errors
        }
      }
    },
    handleTap(clientX, clientY, isTouch) {
      for (const inst of instances) {
        try {
          if (inst.handleTap?.(clientX, clientY, isTouch)) return true;
        } catch {
          // Ignore plugin tap errors
        }
      }
      return false;
    },
    dispose() {
      for (const inst of instances) {
        try {
          inst.dispose();
        } catch {
          // Ignore double-dispose
        }
      }
      instances.length = 0;
    },
  };
}
