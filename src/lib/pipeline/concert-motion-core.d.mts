export interface ArtistMotionProfile {
  key: "the_motans" | "inna" | "lil_uzi_vert" | "swae_lee" | "headliner";
  primary: string;
  secondary: string;
  halo: string;
  skyTop: string;
  skyMid: string;
  laserA: string;
  laserB: string;
  strobeColor: string;
  bpmPulse: number;
}

export function resolveArtistProfile(artistName?: string): ArtistMotionProfile;

export function renderAnimatedConcertSceneMp4(params: {
  ffmpegBin: string;
  artist: string;
  trackTitle: string;
  stageTag?: string;
  sponsors?: Array<{ name: string; bg: string; fg: string }>;
  durationSec?: number;
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  loopSeconds?: number;
  audioFilterArgs?: string | null;
  audioExtraInputs?: string[];
  audioMap?: string | null;
}): Promise<string>;
