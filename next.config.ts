import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [
    "ffmpeg-static",
    "ffprobe-static",
    "@resvg/resvg-js",
  ],
  images: {
    unoptimized: true,
  },
  // Seed audio/video never changes between deploys of the same build: let
  // phones keep it in the HTTP cache instead of re-downloading on every visit.
  async headers() {
    return [
      {
        source: "/seed/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
    ];
  },
};

export default nextConfig;
