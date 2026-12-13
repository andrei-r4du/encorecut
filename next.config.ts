import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  // Next.js App Router inline hydration scripts + Three.js KTX2Loader Basis WASM decoder.
  // 'unsafe-eval' is only included in development for Next.js Fast Refresh/HMR.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // Self sprites/POV streams, data/blob canvases & uploads, Deezer/YouTube/Ticketmaster covers.
  "img-src 'self' data: blob: https://*.dzcdn.net https://*.ytimg.com https://*.ticketm.net https://images.universe.com",
  // Self media API/seeds, local blob: upload previews, Deezer 30s studio MP3 previews.
  "media-src 'self' blob: https://*.dzcdn.net",
  "font-src 'self' data:",
  // API/SSE/manifest/basis WASM fetches + blob: loaders; ws:/wss: in dev for HMR.
  `connect-src 'self' blob:${isDev ? " ws: wss:" : ""}`,
  // Three.js KTX2Loader Basis transcoder spawns a blob: Web Worker.
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  // Live Concerts /live/watch embeds YouTube concerts via youtube-nocookie.
  "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value:
      "camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

const nextConfig: NextConfig = {
  serverExternalPackages: [
    "ffmpeg-static",
    "ffprobe-static",
    "@resvg/resvg-js",
  ],
  images: {
    unoptimized: true,
    dangerouslyAllowSVG: false,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: SECURITY_HEADERS,
      },
      // Seed audio/video never changes between deploys of the same build: let
      // phones keep it in the HTTP cache instead of re-downloading on every visit.
      {
        source: "/seed/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
