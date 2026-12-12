import { subscribeWarRoomEvents } from "@/lib/store/events";
import { getStoreMode } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const activeStreamCleanups: Array<() => void> = [];
// Server-wide cap (every fan phone + War Room screen shares it), so it must sit
// well above the expected audience or viewers evict each other in a reconnect loop.
const MAX_CONCURRENT_SSE = 150;

export async function GET(req: Request) {
  const url = new URL(req.url);
  // Gracefully terminate legacy pre-visibility-aware background tabs (HTTP 204 stops EventSource reconnects per spec)
  if (url.searchParams.get("v") !== "2") {
    return new Response(null, { status: 204 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const send = (data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
          );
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

      // Evict the oldest SSE connection once the server-wide cap is reached
      while (activeStreamCleanups.length >= MAX_CONCURRENT_SSE) {
        const oldest = activeStreamCleanups.shift();
        oldest?.();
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
