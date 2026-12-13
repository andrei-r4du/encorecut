import { isWarRoomOperator } from "@/lib/social/auth";
import { getClientIp } from "@/lib/social/rate-limit";
import { subscribeWarRoomEvents, type WarRoomEvent } from "@/lib/store/events";
import { getStoreMode } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const activeStreamCleanups: Array<() => void> = [];
const activeStreamsByIp = new Map<string, number>();
// Server-capacity safety bound only. Do NOT evict other clients' live streams:
// with >8 concurrent fans (concert scale) the old global cap force-closed the
// oldest healthy stream on every new connection, whose client reconnected 2.5s
// later and evicted the next one — a permanent reconnect churn. Browsers already
// cap themselves at ~6 streams per host; each stream cleans up via req.signal
// "abort" when its client disconnects.
const MAX_CONCURRENT_SSE = 250;
const MAX_CONCURRENT_SSE_PER_IP = 10;

// A broadcast event is serialized once, not once per connected War Room screen.
const encodedEvents = new WeakMap<object, Uint8Array>();
const encodedRedactedEvents = new WeakMap<object, Uint8Array>();
const sharedEncoder = new TextEncoder();

function encodeEvent(data: object, redactFanPii: boolean): Uint8Array {
  const cache = redactFanPii ? encodedRedactedEvents : encodedEvents;
  let bytes = cache.get(data);
  if (!bytes) {
    let outbound: object = data;
    if (redactFanPii) {
      const ev = data as WarRoomEvent;
      if (
        (ev.type === "job:insert" || ev.type === "job:update") &&
        ev.payload?.fan
      ) {
        outbound = {
          ...ev,
          payload: {
            ...ev.payload,
            fan: {
              ...ev.payload.fan,
              contact: "",
            },
          },
        };
      }
    }
    bytes = sharedEncoder.encode(`data: ${JSON.stringify(outbound)}\n\n`);
    cache.set(data, bytes);
  }
  return bytes;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  // Gracefully terminate legacy pre-visibility-aware background tabs (HTTP 204 stops EventSource reconnects per spec)
  if (url.searchParams.get("v") !== "2") {
    return new Response(null, { status: 204 });
  }

  const clientIp = getClientIp(req);
  const ipCount = activeStreamsByIp.get(clientIp) ?? 0;
  if (
    activeStreamCleanups.length >= MAX_CONCURRENT_SSE ||
    ipCount >= MAX_CONCURRENT_SSE_PER_IP
  ) {
    return new Response(
      JSON.stringify({ error: "Too many active event streams." }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Retry-After": "10",
        },
      }
    );
  }

  const redactFanPii = !isWarRoomOperator(req);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const send = (data: object) => {
        if (closed) return;
        try {
          controller.enqueue(encodeEvent(data, redactFanPii));
        } catch {
          // Stream closed
        }
      };

      const unsubscribe = subscribeWarRoomEvents((event) => {
        send(event);
      });

      const heartbeat = setInterval(() => {
        send({
          type: "ping",
          payload: { mode: getStoreMode() },
          timestamp: new Date().toISOString(),
        });
      }, 15_000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        const idx = activeStreamCleanups.indexOf(cleanup);
        if (idx !== -1) activeStreamCleanups.splice(idx, 1);
        const currentIpCount = activeStreamsByIp.get(clientIp) ?? 1;
        if (currentIpCount <= 1) {
          activeStreamsByIp.delete(clientIp);
        } else {
          activeStreamsByIp.set(clientIp, currentIpCount - 1);
        }
        try {
          controller.close();
        } catch {
          // Already closed
        }
      };

      // Shed the NEW connection (client retries with backoff) instead of
      // murdering a healthy stream that belongs to another fan.
      if (activeStreamCleanups.length >= MAX_CONCURRENT_SSE) {
        clearInterval(heartbeat);
        unsubscribe();
        controller.close();
        return;
      }
      activeStreamCleanups.push(cleanup);
      activeStreamsByIp.set(clientIp, (activeStreamsByIp.get(clientIp) ?? 0) + 1);

      send({
        type: "connected",
        payload: { mode: getStoreMode() },
        timestamp: new Date().toISOString(),
      });

      req.signal.addEventListener("abort", cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
