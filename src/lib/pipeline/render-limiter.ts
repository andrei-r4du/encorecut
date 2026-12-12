import os from "node:os";

/**
 * Caps concurrent FFmpeg renders. Each 1080x1920 H.264 render already uses several cores;
 * running one per simultaneous upload (20 fans after a drop) thrashes the CPU, makes every
 * render slower than running them in turn, and can exhaust memory. Extra jobs simply wait
 * (their ClipJob stays "processing" in the War Room). Override with RENDER_CONCURRENCY.
 */
function defaultLimit(): number {
  const fromEnv = Number(process.env.RENDER_CONCURRENCY);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  const cores =
    typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

const globalForRender = globalThis as unknown as {
  __encorecutRenderGate?: { active: number; waiters: Array<() => void> };
};
const gate = (globalForRender.__encorecutRenderGate ??= { active: 0, waiters: [] });

export async function withRenderSlot<T>(task: () => Promise<T>): Promise<T> {
  const limit = defaultLimit();
  if (gate.active >= limit) {
    await new Promise<void>((resolve) => gate.waiters.push(resolve));
  } else {
    gate.active++;
  }
  try {
    return await task();
  } finally {
    const next = gate.waiters.shift();
    if (next) next(); // hand the slot over directly
    else gate.active--;
  }
}
