import { describe, it, expect } from "vitest";
import { isTrustedPreviewUrl } from "@/lib/pipeline/audio-match";
describe("isTrustedPreviewUrl", () => {
  it("accepts deezer cdn", () => {
    expect(isTrustedPreviewUrl("https://cdnt-preview.dzcdn.net/api/1/1/a/b/c.mp3?hdnea=exp=1~acl=/x~hmac=1")).toBe(true);
    expect(isTrustedPreviewUrl("https://cdns-preview-d.dzcdn.net/stream/c-abc-3.mp3")).toBe(true);
  });
  it("rejects everything else", () => {
    for (const u of ["http://127.0.0.1:3000/api/clips","http://169.254.169.254/latest/meta-data/","https://evil.com/x.mp3","https://dzcdn.net.evil.com/x.mp3","https://evildzcdn.net/x.mp3","https://user:pw@cdnt-preview.dzcdn.net/x.mp3","https://cdnt-preview.dzcdn.net:8443/x.mp3","file:///etc/passwd","httpx","", undefined, null])
      expect(isTrustedPreviewUrl(u as string)).toBe(false);
  });
});
