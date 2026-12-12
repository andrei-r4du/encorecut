import { NextRequest, NextResponse } from "next/server";
import { listArtistSettings, setArtistManualReview } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const artists = await listArtistSettings();
  return NextResponse.json({ artists });
}

export async function PATCH(req: NextRequest) {
  let body: {
    artist?: string;
    manual_review_required?: boolean;
  };
  try {
    const parsedJson: unknown = await req.json();
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object." },
        { status: 400 }
      );
    }
    body = parsedJson as typeof body;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }
  try {
    const artistName = typeof body.artist === "string" ? body.artist.trim() : "";
    if (!artistName || typeof body.manual_review_required !== "boolean") {
      return NextResponse.json(
        { error: "artist (non-empty string) and manual_review_required (boolean) required." },
        { status: 400 }
      );
    }

    const updated = await setArtistManualReview(
      artistName,
      body.manual_review_required
    );
    return NextResponse.json({ artist: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update artist settings";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
