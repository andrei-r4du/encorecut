import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeOrbitSlots, pickHottestPov } from "@/modules/live-concerts/shared";
import { PovHub } from "@/modules/live-concerts/server/pov-hub";
import { GET, POST, DELETE } from "@/modules/live-concerts/server/router";

const ctx = (...p: string[]) => ({ params: Promise.resolve({ path: p }) });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

describe("orbit rotation", () => {
  it("shows every concert when there are ≤ 3", () => {
    expect(computeOrbitSlots(["a", "b"], 0)).toEqual(["a", "b", null]);
  });

  it("keeps max 3 distinct planets and swaps exactly one slot per tick", () => {
    const ids = ["a", "b", "c", "d", "e"];
    let prev = computeOrbitSlots(ids, 0, 3, 1000);
    for (let t = 1; t < 25; t++) {
      const cur = computeOrbitSlots(ids, t * 1000, 3, 1000);
      expect(new Set(cur).size).toBe(3);
      expect(cur.filter((id, i) => id !== prev[i]).length).toBe(1);
      prev = cur;
    }
  });
});

describe("HOTTEST POV detection", () => {
  it("crowns the fan clearly closest to the stage by GPS", () => {
    expect(
      pickHottestPov([
        { id: "far", distanceM: 120, accuracyM: 10, loudnessDb: -10 },
        { id: "front", distanceM: 15, accuracyM: 8, loudnessDb: -30 },
      ])
    ).toBe("front");
  });

  it("falls back to crowd loudness without GPS and stays quiet when it's too close to call", () => {
    expect(
      pickHottestPov([
        { id: "a", distanceM: null, accuracyM: null, loudnessDb: -12 },
        { id: "b", distanceM: null, accuracyM: null, loudnessDb: -24 },
      ])
    ).toBe("a");
    expect(
      pickHottestPov([
        { id: "a", distanceM: 30, accuracyM: 10, loudnessDb: null },
        { id: "b", distanceM: 32, accuracyM: 10, loudnessDb: null },
      ])
    ).toBeNull();
    expect(pickHottestPov([{ id: "solo", distanceM: 2, accuracyM: 5, loudnessDb: -5 }])).toBeNull();
  });
});

describe("POV hub", () => {
  it("relays frames, ranks by distance to the stage and ends sessions", () => {
    const hub = new PovHub();
    const stage = { lat: 43.9496, lng: 28.6369 };
    const known = new Set(["demo_x"]);
    const a = hub.start({ concertId: "demo_x", label: "Ana", knownConcertIds: known, stageFor: () => stage });
    const b = hub.start({ concertId: "demo_x", label: "Bogdan", knownConcertIds: known, stageFor: () => stage });

    const got: Array<Buffer | null> = [];
    hub.subscribe(a.povId, (f) => got.push(f));

    hub.pushFrame(a.povId, a.token, JPEG, { lat: 43.9497, lng: 28.6369, accuracyM: 6 });
    const ackB = hub.pushFrame(b.povId, b.token, JPEG, { lat: 43.951, lng: 28.6369, accuracyM: 6 });

    expect(got.length).toBe(1);
    expect(ackB.hottest).toBe(false);
    expect(hub.hottestFor("demo_x")).toBe(a.povId);
    expect(hub.povsFor("demo_x")[0].id).toBe(a.povId);
    expect(() => hub.pushFrame(a.povId, "wrong-token-wrong-token-wrong-tk", JPEG, {})).toThrow();

    hub.stop(a.povId, a.token);
    expect(got.at(-1)).toBeNull();
    expect(hub.povsFor("demo_x").map((p) => p.id)).toEqual([b.povId]);
  });

  it("creates a fan-live concert for an unknown concert name", () => {
    const hub = new PovHub();
    const s = hub.start({ concertTitle: "Subcarpați @ Arenele Romane", knownConcertIds: new Set() });
    expect(s.concertId).toBe("fan_subcarpati-arenele-romane");
    hub.pushFrame(s.povId, s.token, JPEG, {});
    expect(hub.snapshot().fanConcerts.map((c) => c.id)).toContain(s.concertId);
  });
});

describe("API router", () => {
  it("lists concerts (demo feeds with zero keys) and runs a POV live end-to-end", async () => {
    const list = await (await GET(new Request("http://x/api/live-concerts"), ctx())).json();
    expect(Array.isArray(list.concerts)).toBe(true);
    expect(list.sources.fan_live).toBe(true);

    const start = await POST(
      new Request("http://x/api/live-concerts/pov", {
        method: "POST",
        body: JSON.stringify({ concertTitle: "Test Gig", label: "Tester" }),
      }),
      ctx("pov")
    );
    expect(start.status).toBe(201);
    const { povId, token, concertId } = await start.json();

    const frame = await POST(
      new Request(`http://x/api/live-concerts/pov/${povId}/frame?db=-14`, {
        method: "POST",
        headers: { "x-pov-token": token },
        body: JPEG,
      }),
      ctx("pov", povId, "frame")
    );
    expect(frame.status).toBe(200);

    const detail = await (await GET(new Request("http://x"), ctx("concert", concertId))).json();
    expect(detail.povs[0].label).toBe("Tester");

    const snap = await GET(new Request("http://x"), ctx("pov", povId, "frame"));
    expect(snap.headers.get("content-type")).toBe("image/jpeg");

    const abort = new AbortController();
    const mjpeg = await GET(new Request("http://x", { signal: abort.signal }), ctx("pov", povId, "stream"));
    expect(mjpeg.headers.get("content-type")).toContain("multipart/x-mixed-replace");
    const reader = mjpeg.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value!.slice(0, 40))).toContain("--encorecutpov");
    abort.abort();

    const stop = await DELETE(
      new Request("http://x", { method: "DELETE", headers: { "x-pov-token": token } }),
      ctx("pov", povId)
    );
    expect(stop.status).toBe(200);
    const after = await GET(new Request("http://x"), ctx("concert", concertId));
    expect(after.status).toBe(404);
  });

  it("rejects bad input", async () => {
    const bad = await POST(new Request("http://x", { method: "POST", body: "{nope" }), ctx("pov"));
    expect(bad.status).toBe(400);
    const nullBody = await POST(new Request("http://x", { method: "POST", body: "null" }), ctx("pov"));
    expect(nullBody.status).toBe(400);
    const arrayBody = await POST(new Request("http://x", { method: "POST", body: "[]" }), ctx("pov"));
    expect(arrayBody.status).toBe(400);
    const empty = await POST(new Request("http://x", { method: "POST", body: "{}" }), ctx("pov"));
    expect(empty.status).toBe(400);
    const unauthFrame = await POST(
      new Request("http://x/api/live-concerts/pov/nonexistent/frame", {
        method: "POST",
        body: JPEG,
      }),
      ctx("pov", "nonexistent", "frame")
    );
    expect([401, 403, 404]).toContain(unauthFrame.status);
  });
});

describe("LEGO installer", () => {
  it("re-attaches to a stock core, is idempotent, and uninstalls cleanly", () => {
    const root = process.cwd();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lego-"));
    const copy = (rel: string) => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.cpSync(path.join(root, rel), path.join(tmp, rel), { recursive: true });
    };
    copy("src/modules");
    copy("src/components/SolarSystemNav.tsx");
    copy("src/app/layout.tsx");
    copy(".env.example");
    const installer = path.join(tmp, "src/modules/lego/install.mjs");
    const run = (...a: string[]) => execFileSync(process.execPath, [installer, ...a], { encoding: "utf-8" });

    // Simulate "pulled a newer core that never heard of the module" (CRLF, Windows checkout).
    run("--uninstall");
    const nav = path.join(tmp, "src/components/SolarSystemNav.tsx");
    const stock = fs.readFileSync(nav, "utf-8");
    expect(stock).not.toContain("@lego");
    fs.writeFileSync(nav, stock.replace(/\r?\n/g, "\r\n"));

    run();
    const once = fs.readFileSync(nav, "utf-8");
    expect(once.match(/@lego/g)?.length).toBe(5);
    expect(once).not.toMatch(/[^\r]\n/);
    run();
    expect(fs.readFileSync(nav, "utf-8")).toBe(once);
    expect(fs.existsSync(path.join(tmp, "src/app/live/page.tsx"))).toBe(true);

    run("--uninstall");
    expect(fs.readFileSync(nav, "utf-8")).toBe(stock.replace(/\r?\n/g, "\r\n"));
    expect(fs.existsSync(path.join(tmp, "src/app/live/page.tsx"))).toBe(false);
    expect(fs.readFileSync(path.join(tmp, ".env.example"), "utf-8")).not.toContain("@lego");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
