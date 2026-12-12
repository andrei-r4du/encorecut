import os from "node:os";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function detectLanIp(): string {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ ip: string; score: number }> = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    // Deprioritize virtual adapters (WSL, Hyper-V, Docker, VirtualBox)
    const isVirtual =
      lowerName.includes("vethernet") ||
      lowerName.includes("wsl") ||
      lowerName.includes("docker") ||
      lowerName.includes("vmware") ||
      lowerName.includes("virtual");

    for (const addr of entries) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      let score = isVirtual ? 1 : 10;
      if (lowerName.includes("wi-fi") || lowerName.includes("wlan")) score += 5;
      if (addr.address.startsWith("192.168.")) score += 4;
      else if (addr.address.startsWith("172.")) score += 3;
      else if (addr.address.startsWith("10.")) score += 2;
      candidates.push({ ip: addr.address, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.ip ?? "127.0.0.1";
}

export async function GET(req: NextRequest) {
  const ip = detectLanIp();
  const port = process.env.PORT || req.nextUrl.port || "3000";
  const stageQr = req.nextUrl.searchParams.get("stage") || "main_stage";

  return NextResponse.json({
    ip,
    port,
    lanBaseUrl: `http://${ip}:${port}`,
    stageUrl: `http://${ip}:${port}/stage/${encodeURIComponent(stageQr)}`,
  });
}
