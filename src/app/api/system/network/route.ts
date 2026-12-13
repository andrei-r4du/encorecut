import os from "node:os";
import { NextRequest } from "next/server";
import { isWarRoomOperator } from "@/lib/social/auth";
import { jsonNoStore } from "@/lib/social/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAFE_STAGE_QR_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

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

function sanitizeStageQr(raw: string | null): string {
  const trimmed = (raw ?? "").trim();
  return SAFE_STAGE_QR_REGEX.test(trimmed) ? trimmed : "main_stage";
}

export async function GET(req: NextRequest) {
  const stageQr = sanitizeStageQr(req.nextUrl.searchParams.get("stage"));

  // In production, avoid disclosing internal RFC1918 host network interface IPs
  // to unauthenticated remote callers.
  if (process.env.NODE_ENV === "production" && !isWarRoomOperator(req)) {
    const publicBase =
      process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "") ||
      req.nextUrl.origin;
    return jsonNoStore({
      ip: null,
      port: null,
      lanBaseUrl: publicBase,
      stageUrl: `${publicBase}/stage/${encodeURIComponent(stageQr)}`,
    });
  }

  const ip = detectLanIp();
  const port = process.env.PORT || req.nextUrl.port || "3000";

  return jsonNoStore({
    ip,
    port,
    lanBaseUrl: `http://${ip}:${port}`,
    stageUrl: `http://${ip}:${port}/stage/${encodeURIComponent(stageQr)}`,
  });
}
