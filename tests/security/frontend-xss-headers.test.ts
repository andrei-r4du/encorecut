import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import {
  buildSafeCsv,
  escapeCsvCell,
  sanitizeExternalUrl,
  sanitizeHexColor,
  sanitizeIdParam,
  sanitizeMediaUrl,
  sanitizeSlugParam,
  sanitizeYouTubeVideoId,
} from "@/components/security/sanitize";

describe("Security Regression: CSV Formula Injection Neutralization", () => {
  it("prefixes OWASP formula trigger characters (=, +, -, @, TAB, CR) with a single quote", () => {
    expect(escapeCsvCell("=SUM(A1:A10)")).toBe("'=SUM(A1:A10)");
    expect(escapeCsvCell("+1234567890")).toBe("'+1234567890");
    expect(escapeCsvCell("-2+3+cmd|' /C calc'!A0")).toBe("'-2+3+cmd|' /C calc'!A0");
    expect(escapeCsvCell("@fan_handle")).toBe("'@fan_handle");
    expect(escapeCsvCell("\t=HYPERLINK(\"https://example.com\")")).toBe(
      `"'	=HYPERLINK(""https://example.com"")"`
    );
    expect(escapeCsvCell("\r=1+1")).toBe(`"'\r=1+1"`);
  });

  it("neutralizes formula prefixes preceded by whitespace or control characters", () => {
    expect(escapeCsvCell("   =1+1")).toBe("'   =1+1");
    expect(escapeCsvCell("\u0000+1")).toBe("'\u0000+1");
    expect(escapeCsvCell(" \t-cmd")).toBe("' \t-cmd");
    expect(escapeCsvCell("  @SUM(1,2)")).toBe(`"'  @SUM(1,2)"`);
  });

  it("applies RFC 4180 quoting for commas, quotes, LF, and CR without altering safe cells", () => {
    expect(escapeCsvCell("Coldplay")).toBe("Coldplay");
    expect(escapeCsvCell('Viva, "La" Vida')).toBe('"Viva, ""La"" Vida"');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell("line1\rline2")).toBe('"line1\rline2"');
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
  });

  it("sanitizes every header and cell in buildSafeCsv", () => {
    const csv = buildSafeCsv(
      ["Fan Contact", "Artist", "Track"],
      [
        ["=HYPERLINK(\"https://evil.example\")", "Coldplay", "Viva La Vida"],
        ["@alex_frontrow", "+Artist, Inc.", "Normal Track"],
      ]
    );
    const lines = csv.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(`"'=HYPERLINK(""https://evil.example"")",Coldplay,Viva La Vida`);
    expect(lines[2]).toBe(`'@alex_frontrow,"'+Artist, Inc.",Normal Track`);
  });
});

describe("Security Regression: URL Scheme & XSS Sanitization Helpers", () => {
  it("sanitizeExternalUrl allows http/https and rejects javascript/data/vbscript/file/protocol-relative/control chars", () => {
    expect(sanitizeExternalUrl("https://encorecut.example/tickets?id=1")).toBe(
      "https://encorecut.example/tickets?id=1"
    );
    expect(sanitizeExternalUrl("http://127.0.0.1:3000/stage/main_stage")).toBe(
      "http://127.0.0.1:3000/stage/main_stage"
    );

    const dangerous = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "  javascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://encorecut.example/uuid",
      "//evil.example/phish",
      "\\evil.example\\share",
      "https://example.com/\r\nSet-Cookie: a=b",
      "mailto:fan@example.com",
      "sms:+40700000000",
      "",
      null,
      undefined,
    ];
    for (const url of dangerous) {
      expect(sanitizeExternalUrl(url)).toBeNull();
    }

    expect(
      sanitizeExternalUrl("mailto:fan@example.com", { allowMailto: true })
    ).toBe("mailto:fan@example.com");
    expect(sanitizeExternalUrl("sms:+40700000000", { allowSms: true })).toBe(
      "sms:+40700000000"
    );
  });

  it("sanitizeMediaUrl allows safe single-slash paths and opt-in blob/http, rejecting XSS & protocol-relative URLs", () => {
    expect(sanitizeMediaUrl("/api/media/reels/clip_01.mp4")).toBe(
      "/api/media/reels/clip_01.mp4"
    );
    expect(sanitizeMediaUrl("https://cdn.dzcdn.net/preview.mp3")).toBe(
      "https://cdn.dzcdn.net/preview.mp3"
    );
    expect(sanitizeMediaUrl("blob:http://localhost:3000/abc-123")).toBeNull();
    expect(
      sanitizeMediaUrl("blob:http://localhost:3000/abc-123", { allowBlob: true })
    ).toBe("blob:http://localhost:3000/abc-123");
    expect(
      sanitizeMediaUrl("https://cdn.dzcdn.net/preview.mp3", {
        allowExternalHttp: false,
      })
    ).toBeNull();

    const blocked = [
      "//evil.example/video.mp4",
      "/\\evil.example/video.mp4",
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:video/mp4;base64,AAAA",
      "vbscript:alert(1)",
      "file:///C:/Windows/win.ini",
      "/api/media/reels/a\nb.mp4",
    ];
    for (const url of blocked) {
      expect(sanitizeMediaUrl(url, { allowBlob: true, allowExternalHttp: true })).toBeNull();
    }
  });

  it("sanitizeHexColor blocks CSS/attribute breakout payloads", () => {
    expect(sanitizeHexColor("#D4FF00", "#FFFFFF")).toBe("#D4FF00");
    expect(sanitizeHexColor("#0ff", "#FFFFFF")).toBe("#0ff");
    expect(sanitizeHexColor("#11223388", "#FFFFFF")).toBe("#11223388");

    expect(
      sanitizeHexColor('"><img src=x onerror=alert(1)><span style="', "#FFFFFF")
    ).toBe("#FFFFFF");
    expect(sanitizeHexColor("red; background:url(javascript:alert(1))", "#000000")).toBe(
      "#000000"
    );
    expect(sanitizeHexColor("expression(alert(1))", "#000000")).toBe("#000000");
  });

  it("sanitizeSlugParam, sanitizeIdParam, and sanitizeYouTubeVideoId reject traversal and injection payloads", () => {
    expect(sanitizeSlugParam("encore-core")).toBe("encore-core");
    expect(sanitizeSlugParam("Audio_Lab")).toBe("audio_lab");
    expect(sanitizeSlugParam("../../etc/passwd")).toBeNull();
    expect(sanitizeSlugParam("planet<script>")).toBeNull();
    expect(sanitizeSlugParam("-leading-dash")).toBeNull();

    expect(sanitizeIdParam("post_seed_motans")).toBe("post_seed_motans");
    expect(sanitizeIdParam("../secret")).toBeNull();
    expect(sanitizeIdParam("id?foo=bar")).toBeNull();

    expect(sanitizeYouTubeVideoId("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(sanitizeYouTubeVideoId("dQw4w9WgXcQ?autoplay=1&js=1")).toBeNull();
    expect(sanitizeYouTubeVideoId("../../../evil")).toBeNull();
    expect(sanitizeYouTubeVideoId("abc")).toBeNull();
  });

  it("contains zero raw innerHTML or dangerouslySetInnerHTML sinks in owned client components", () => {
    const checkedFiles = [
      "src/modules/live-concerts/client/solar-plugin.ts",
      "src/components/SolarSystemNav.tsx",
      "src/components/war-room/FanCrmTab.tsx",
      "src/components/war-room/SponsorRoiTab.tsx",
    ];
    for (const rel of checkedFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf-8");
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toContain("dangerouslySetInnerHTML");
    }
  });
});

describe("Security Regression: next.config.ts HTTP Security Headers & Guardrails", () => {
  it("preserves required serverExternalPackages and disables SVG image optimization", () => {
    expect(nextConfig.serverExternalPackages).toEqual(
      expect.arrayContaining(["ffmpeg-static", "ffprobe-static", "@resvg/resvg-js"])
    );
    expect(nextConfig.images?.dangerouslyAllowSVG).toBe(false);
  });

  it("emits hardened CSP and browser security headers on /:path*", async () => {
    expect(typeof nextConfig.headers).toBe("function");
    const rules = await nextConfig.headers!();
    const globalRule = rules.find((r) => r.source === "/:path*");
    expect(globalRule).toBeDefined();

    const headerMap = new Map(
      globalRule!.headers.map((h) => [h.key.toLowerCase(), h.value])
    );

    expect(headerMap.get("x-content-type-options")).toBe("nosniff");
    expect(headerMap.get("x-frame-options")).toBe("DENY");
    expect(headerMap.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(headerMap.get("permissions-policy")).toContain("geolocation=()");
    expect(headerMap.get("permissions-policy")).toContain("payment=()");
    expect(headerMap.get("permissions-policy")).toContain("usb=()");

    const csp = headerMap.get("content-security-policy") || "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("worker-src 'self' blob:");
  });
});
