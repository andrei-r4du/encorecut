import { HOME_COUNTRY, loadProviderConcerts } from "@/modules/live-concerts/server/providers";
import { MAX_FRAME_BYTES, PovHubError, povHub } from "@/modules/live-concerts/server/pov-hub";
import { checkSameOrigin, hasPrototypePollutionKey } from "@/lib/social/http";
import { enforceRateLimit } from "@/lib/social/rate-limit";
import type {
  CatalogResponse,
  ConcertDetail,
  LiveConcert,
} from "@/modules/live-concerts/types";

const MAX_POV_START_JSON_BYTES = 16 * 1024;

/**
 * Single catch-all API for the module, mounted at /api/live-concerts/[[...path]].
 *   GET    /api/live-concerts                     catalog (all live concerts)
 *   GET    /api/live-concerts/concert/:id         concert + live POVs + hottest
 *   POST   /api/live-concerts/pov                 start a POV live  {concertId | concertTitle, label}
 *   POST   /api/live-concerts/pov/:id/frame       push JPEG frame  (x-pov-token, ?lat&lng&acc&db)
 *   DELETE /api/live-concerts/pov/:id             stop            (x-pov-token)
 *   GET    /api/live-concerts/pov/:id/stream      MJPEG live view for <img>
 *   GET    /api/live-concerts/pov/:id/frame       latest JPEG (thumbnails / fallback)
 */

type Ctx = { params: Promise<{ path?: string[] }> };

/** Reads a request body, giving up (null) as soon as it exceeds `max` bytes. */
async function readBodyCapped(req: Request, max: number): Promise<Buffer | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts, total);
}

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

const fail = (err: unknown) => {
  if (err instanceof PovHubError) return json({ error: err.message }, err.status);
  console.error("[live-concerts]", err);
  return json({ error: "Live concerts are unavailable right now." }, 500);
};

async function buildCatalog(): Promise<CatalogResponse> {
  const { concerts, sources } = await loadProviderConcerts();
  const { counts, fanConcerts } = povHub.snapshot();

  const all: LiveConcert[] = [...fanConcerts, ...concerts].map((c) => ({
    ...c,
    povCount: counts.get(c.id) ?? 0,
    hottestPovId: povHub.hottestFor(c.id),
  }));

  // Concerts with fans streaming first, then ones with an official in-app feed, local before international.
  all.sort(
    (a, b) =>
      b.povCount - a.povCount ||
      Number(Boolean(b.stream)) - Number(Boolean(a.stream)) ||
      Number(b.scope === "local") - Number(a.scope === "local") ||
      Number(Boolean(a.demo)) - Number(Boolean(b.demo))
  );

  return { concerts: all, homeCountry: HOME_COUNTRY, updatedAt: Date.now(), sources };
}

async function findConcert(id: string): Promise<LiveConcert | undefined> {
  const fan = povHub.fanConcert(id);
  if (fan) return fan;
  const { concerts } = await loadProviderConcerts();
  return concerts.find((c) => c.id === id);
}

function mjpegStream(req: Request, povId: string): Response {
  const boundary = "encorecutpov";
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      const send = (frame: Buffer | null) => {
        if (closed) return;
        if (!frame) return close();
        // Slow viewer? Drop this frame instead of buffering (keeps latency low on phones).
        if (controller.desiredSize !== null && controller.desiredSize <= 0) return;
        const head = encoder.encode(
          `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.byteLength}\r\n\r\n`
        );
        const chunk = new Uint8Array(head.byteLength + frame.byteLength + 2);
        chunk.set(head, 0);
        chunk.set(frame, head.byteLength);
        chunk.set([13, 10], head.byteLength + frame.byteLength);
        try {
          controller.enqueue(chunk);
        } catch {
          close();
        }
      };

      unsubscribe = povHub.subscribe(povId, send);
      if (!unsubscribe) return close();
      const latest = povHub.latestFrame(povId);
      if (latest) send(latest.frame);
      req.signal.addEventListener("abort", close);
    },
    cancel() {
      unsubscribe?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": `multipart/x-mixed-replace; boundary=${boundary}`,
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "X-Content-Type-Options": "nosniff",
      Pragma: "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  try {
    const p = (await ctx.params).path ?? [];

    if (p.length === 0) return json(await buildCatalog());

    if (p[0] === "concert" && p[1]) {
      const concert = await findConcert(p[1]);
      if (!concert) return json({ error: "This concert is no longer live." }, 404);
      const povs = povHub.povsFor(concert.id);
      const detail: ConcertDetail = {
        ...concert,
        povCount: povs.length,
        hottestPovId: povHub.hottestFor(concert.id),
        povs,
      };
      return json(detail);
    }

    if (p[0] === "pov" && p[1] && p[2] === "stream") return mjpegStream(req, p[1]);

    if (p[0] === "pov" && p[1] && p[2] === "frame") {
      const latest = povHub.latestFrame(p[1]);
      if (!latest) return json({ error: "No frame" }, 404);
      return new Response(new Uint8Array(latest.frame), {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Seq": String(latest.seq),
        },
      });
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  try {
    const originCheck = checkSameOrigin(req);
    if (!originCheck.ok) {
      return json({ error: originCheck.error }, originCheck.status);
    }

    const p = (await ctx.params).path ?? [];

    if (p.length === 1 && p[0] === "pov") {
      const limited = enforceRateLimit(req, "live:pov_start");
      if (limited) return limited;

      const rawBuf = await readBodyCapped(req, MAX_POV_START_JSON_BYTES);
      if (!rawBuf) return json({ error: "Request body too large." }, 413);

      let body: { concertId?: string; concertTitle?: string; label?: string } = {};
      try {
        const parsedJson: unknown = JSON.parse(rawBuf.toString("utf-8"));
        if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
          return json({ error: "Request body must be a JSON object." }, 400);
        }
        if (hasPrototypePollutionKey(parsedJson)) {
          return json({ error: "Disallowed property name in request payload." }, 400);
        }
        body = parsedJson as typeof body;
      } catch {
        return json({ error: "Invalid JSON body." }, 400);
      }
      const { concerts } = await loadProviderConcerts();
      const started = povHub.start({
        concertId: body.concertId,
        concertTitle:
          body.concertTitle ?? concerts.find((c) => c.id === body.concertId)?.title,
        label: body.label,
        knownConcertIds: new Set(concerts.map((c) => c.id)),
        stageFor: (id) => concerts.find((c) => c.id === id)?.stage,
      });
      return json(started, 201);
    }

    if (p[0] === "pov" && p[1] && p[2] === "frame") {
      const token = req.headers.get("x-pov-token") ?? "";
      const url = new URL(req.url);
      const q = (k: string) => url.searchParams.get(k);
      // Authenticate and size-check BEFORE reading the body: previously any client could
      // make the server buffer an arbitrarily large upload in memory, token or not.
      povHub.assertCanPush(p[1], token);
      const frame = await readBodyCapped(req, MAX_FRAME_BYTES);
      if (!frame) throw new PovHubError(413, "Frame too large.");
      const num = (k: string) => {
        const v = q(k);
        return v === null || v.trim() === "" ? null : Number(v); // "?lat=" is not 0°
      };
      const ack = povHub.pushFrame(p[1], token, frame, {
        lat: num("lat"),
        lng: num("lng"),
        accuracyM: num("acc"),
        loudnessDb: num("db"),
      });
      return json(ack);
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  try {
    const originCheck = checkSameOrigin(req);
    if (!originCheck.ok) {
      return json({ error: originCheck.error }, originCheck.status);
    }

    const p = (await ctx.params).path ?? [];
    if (p[0] === "pov" && p[1]) {
      povHub.stop(p[1], req.headers.get("x-pov-token") ?? "");
      return json({ ok: true });
    }
    return json({ error: "Not found" }, 404);
  } catch (err) {
    return fail(err);
  }
}
