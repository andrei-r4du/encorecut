export type ConcertScope = "local" | "international";
export type ConcertSource = "ticketmaster" | "youtube" | "recording" | "fan_live" | "demo";

export type ConcertStream =
  | { kind: "youtube"; videoId: string }
  | { kind: "video"; url: string };

export interface LiveConcert {
  id: string;
  title: string;
  venue?: string;
  city?: string;
  country?: string;
  scope: ConcertScope;
  source: ConcertSource;
  startedAt?: string;
  /** "Take me to the concert" — event / ticket / watch page. */
  eventUrl?: string;
  /** Stage position used to rank fan POVs by distance. */
  stage?: { lat: number; lng: number };
  /** Official feed playable inside the app. */
  stream?: ConcertStream;
  imageUrl?: string;
  accent: string;
  povCount: number;
  hottestPovId: string | null;
  demo?: boolean;
  /** Set for real concerts that were recorded earlier (not on air now): when, e.g. "2025". */
  recorded?: string;
}

export interface PovSummary {
  id: string;
  concertId: string;
  label: string;
  startedAt: number;
  viewers: number;
  frameSeq: number;
  distanceM: number | null;
  loudnessDb: number | null;
  hottest: boolean;
}

export interface ConcertDetail extends LiveConcert {
  povs: PovSummary[];
}

export interface CatalogResponse {
  concerts: LiveConcert[];
  homeCountry: string;
  updatedAt: number;
  sources: Record<ConcertSource, boolean>;
}

export interface StartPovResponse {
  povId: string;
  token: string;
  concertId: string;
}

export interface FrameAck {
  viewers: number;
  hottest: boolean;
  distanceM: number | null;
}
