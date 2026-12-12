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
};

export default nextConfig;
