import { NextRequest } from "next/server";
import { authorizeWarRoomMutation } from "@/lib/social/auth";
import {
  assertSameOrigin,
  jsonNoStore,
  readSafeJsonObject,
} from "@/lib/social/http";
import { hasDangerousHtml, sanitizeText } from "@/lib/social/schema";
import { SocialError } from "@/lib/social/store";
import { listArtistSettings, setArtistManualReview } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const artists = await listArtistSettings();
    return jsonNoStore({ artists });
  } catch {
    return jsonNoStore({ error: "Failed to load artist settings." }, 500);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const auth = authorizeWarRoomMutation(req);
    if (!auth.ok) {
      return jsonNoStore({ error: auth.error }, auth.status);
    }

    const body = await readSafeJsonObject(req);
    const artistName =
      typeof body.artist === "string" ? sanitizeText(body.artist) : "";
    if (
      !artistName ||
      artistName.length > 80 ||
      hasDangerousHtml(artistName) ||
      typeof body.manual_review_required !== "boolean"
    ) {
      return jsonNoStore(
        {
          error:
            "artist (valid non-empty string up to 80 chars) and manual_review_required (boolean) required.",
        },
        400
      );
    }

    const updated = await setArtistManualReview(
      artistName,
      body.manual_review_required
    );
    return jsonNoStore({ artist: updated });
  } catch (err) {
    if (err instanceof SocialError) {
      return jsonNoStore({ error: err.message }, err.status);
    }
    console.error("[api/artists]", err);
    return jsonNoStore({ error: "Failed to update artist settings." }, 500);
  }
}
