import type { Metadata, Viewport } from "next";
import { preconnect } from "react-dom";
import "@fontsource/space-grotesk/400.css";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "./globals.css";
import { LegoGlobalUi } from "@/modules/lego/LegoGlobalUi"; // @lego

export const metadata: Metadata = {
  title: "EncoreCut — Live Concert Reel Studio",
  description:
    "Turn live concert smartphone clips into studio-synced vertical reels with zero app downloads.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#090B10",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Album covers come from Deezer's CDN: open the TLS connection while the
  // page is still parsing so the first cover paints sooner.
  preconnect("https://cdn-images.dzcdn.net");
  return (
    <html lang="en" className="dark">
      <body className="liquid-canvas min-h-screen text-[#F5F7FB] antialiased selection:bg-[#7DD3FC] selection:text-[#090B10]">
        {children}
        <LegoGlobalUi /> {/* @lego */}
      </body>
    </html>
  );
}
