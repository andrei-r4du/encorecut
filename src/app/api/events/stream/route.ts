import { subscribeWarRoomEvents } from "@/lib/store/events";
import { getStoreMode } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const activeStreamCleanups: Array<() => void> = [];
// Server-capacity safety bound only. Do NOT evict other clients' live streams:
// with >8 concurrent fans (concert scale) the old global cap force-closed the
// oldest healthy stream on every new connection, whose client reconnected 2.5s
// later and evicted the next one — a permanent reconnect churn. Browsers already
// cap themselves at ~6 streams per host; each stream cleans up via req.signal
// "abort" when its client disconnects.
const MAX_CONCURRENT_SSE = 250;

// A broadcast event is serialized once, not once per connected War Room screen.
const encodedEvents = new WeakMap<object, Uint8Array>();
const sharedEncoder = new TextEncoder();
function encodeEvent(data: object): Uint8Array {
  let bytes = encodedEvents.get(data);
  if (!bytes) {
    bytes = sharedEncoder.encode(`data: ${JSON.stringify(data)}\n\n`);
    encodedEvents.set(data, bytes);
  }
  return bytes;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  // Gracefully terminate legacy pre-visibility-aware background tabs (HTTP 204 stops EventSource reconnects per spec)
  if (url.searchParams.get("v") !== "2") {
    return new Response(null, { status: 204 });
  }


  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const send = (data: object) => {
        if (closed) return;
        try {
          controller.enqueue(encodeEvent(data));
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
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
