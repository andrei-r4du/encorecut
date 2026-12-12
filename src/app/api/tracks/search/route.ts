import { NextRequest, NextResponse } from "next/server";
import { searchDeezerCatalog } from "@/lib/pipeline/audio-match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const query = (searchParams.get("q") ?? "").trim().slice(0, 120);
    const limitRaw = Number(searchParams.get("limit") ?? "8");
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(12, Math.round(limitRaw)))
      : 8;

    const result = await searchDeezerCatalog(query, limit);
    return NextResponse.json(result);
  } catch {
    return NextResponse.json(
      {
        tracks: [],
        source: "local_fallback",
        error: "Track catalog is temporarily unavailable.",
      },
      { status: 500 }
    );
  }
}
