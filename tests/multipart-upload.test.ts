import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseMultipartToDisk, UploadError } from "@/lib/upload/multipart-to-disk";

const LIMITS = {
  totalBytes: 10_000,
  maxFiles: 3,
  perField: { files: 4_000, studio_audio: 2_000 },
};

function formRequest(form: FormData, chunked = false): Request {
  const req = new Request("http://x/api/clips", { method: "POST", body: form });
  if (!chunked) return req;
  // Re-wrap the body as an unsized stream: no Content-Length, like a chunked upload.
  return new Request("http://x/api/clips", {
    method: "POST",
    headers: { "content-type": req.headers.get("content-type")! },
    body: req.body,
    duplex: "half",
  } as RequestInit);
}

const bytes = (n: number, fill = 7) => new Blob([new Uint8Array(n).fill(fill)]);

describe("streaming multipart upload to disk", () => {
  it("writes files to disk and returns form fields", async () => {
    const form = new FormData();
    form.set("contact", "fan@example.com");
    form.set("ugc_consent", "true");
    form.append("files", bytes(3_000, 1), "clip1.mp4");
    form.append("files", bytes(1_500, 2), "clip2.mov");
    form.set("studio_audio", bytes(1_000, 3), "studio.mp3");

    const up = await parseMultipartToDisk(formRequest(form), LIMITS);
    try {
      expect(up.fields.get("contact")).toBe("fan@example.com");
      expect(up.fields.get("ugc_consent")).toBe("true");
      expect(up.files.map((f) => [f.field, f.originalName, f.size])).toEqual([
        ["files", "clip1.mp4", 3_000],
        ["files", "clip2.mov", 1_500],
        ["studio_audio", "studio.mp3", 1_000],
      ]);
      const first = fs.readFileSync(up.files[0].tempPath);
      expect(first.length).toBe(3_000);
      expect(first.every((b) => b === 1)).toBe(true);
    } finally {
      up.cleanup();
    }
    expect(fs.existsSync(up.files[0].tempPath)).toBe(false);
  });

  it("rejects a file over its per-field limit with 413 and leaves nothing on disk", async () => {
    const form = new FormData();
    form.set("studio_audio", bytes(2_500), "huge.wav");
    const err = await parseMultipartToDisk(formRequest(form), LIMITS).catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect((err as UploadError).status).toBe(413);
  });

  it("enforces the total limit on chunked uploads without Content-Length", async () => {
    const form = new FormData();
    for (let i = 0; i < 3; i++) form.append("files", bytes(3_900), `c${i}.mp4`);
    form.set("pad", "x".repeat(60_000)); // field too long as well; either limit must trip
    const req = formRequest(form, true);
    expect(req.headers.get("content-length")).toBeNull();
    const err = await parseMultipartToDisk(req, { ...LIMITS, totalBytes: 9_000 }).catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
  });

  it("rejects too many files", async () => {
    const form = new FormData();
    for (let i = 0; i < 4; i++) form.append("files", bytes(10), `c${i}.mp4`);
    const err = await parseMultipartToDisk(formRequest(form), LIMITS).catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect((err as UploadError).status).toBe(400);
  });

  it("ignores files sent under unknown field names", async () => {
    const form = new FormData();
    form.append("evil", bytes(50_000), "x.bin");
    form.append("files", bytes(100), "ok.mp4");
    const up = await parseMultipartToDisk(formRequest(form), LIMITS);
    try {
      expect(up.files.map((f) => f.originalName)).toEqual(["ok.mp4"]);
    } finally {
      up.cleanup();
    }
  });
});
