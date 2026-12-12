"use client";

/**
 * Shared Web Audio analyser per media element (one MediaElementSource per element is
 * all the browser allows). Lives outside the 3D scene module so players can release
 * rigs without pulling three.js into their bundle.
 */

export interface AudioRig {
  ctx: AudioContext;
  analyser: AnalyserNode;
  bins: Uint8Array<ArrayBuffer>;
}

const mediaAudioRigCache = new WeakMap<HTMLMediaElement, AudioRig>();
const mediaAudioRigFailed = new WeakSet<HTMLMediaElement>();

export function ensureAudioRig(el: HTMLMediaElement): AudioRig | null {
  const existing = mediaAudioRigCache.get(el);
  if (existing) return existing;
  // An element that failed to bind once (already bound to another graph) can
  // never join a graph — retrying would build a fresh AudioContext every frame
  // while audioActive, so remember the failure instead.
  if (mediaAudioRigFailed.has(el)) return null;
  let ctx: AudioContext | null = null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.82;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const rig: AudioRig = {
      ctx,
      analyser,
      bins: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
    };
    mediaAudioRigCache.set(el, rig);
    return rig;
  } catch {
    // Release the context built for the failed attempt so it doesn't leak,
    // then cache the failure to stop the per-frame retry loop.
    ctx?.close().catch(() => {});
    mediaAudioRigFailed.add(el);
    return null;
  }
}

// Explicitly tear down a rig when its media element is going away for good
// (player unmount). The rigs of live A/B-toggle elements are deliberately kept:
// closing them would permanently mute the element once it is toggled back.
export function releaseAudioRig(el: HTMLMediaElement | null): void {
  if (!el) return;
  const rig = mediaAudioRigCache.get(el);
  if (rig) {
    void rig.ctx.close().catch(() => {});
    mediaAudioRigCache.delete(el);
  }
  mediaAudioRigFailed.delete(el);
}
