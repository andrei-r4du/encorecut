import { describe, expect, it } from "vitest";
import {
  getStockFootageAdapterStatus,
  listCustomConcertClips,
  resolveConcertStockClips,
} from "@/lib/pipeline/stock-footage";

describe("Stock concert footage sourcing & custom clip resolution", () => {
  it("reports adapter telemetry cleanly in zero-key mode", () => {
    const status = getStockFootageAdapterStatus();
    expect(status.label).toBe("Concert Footage");
    expect(status.status.length).toBeGreaterThan(0);
  });

  it("handles empty custom-concert-clips directory and offline stock resolution gracefully", async () => {
    const prevOffline = process.env.ENCORECUT_OFFLINE;
    process.env.ENCORECUT_OFFLINE = "1";
    try {
      const custom = listCustomConcertClips();
      expect(Array.isArray(custom)).toBe(true);
      const clips = await resolveConcertStockClips({ artistHint: "The Motans" });
      expect(Array.isArray(clips)).toBe(true);
    } finally {
      if (prevOffline === undefined) delete process.env.ENCORECUT_OFFLINE;
      else process.env.ENCORECUT_OFFLINE = prevOffline;
    }
  });
});
