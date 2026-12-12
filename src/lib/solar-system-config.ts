export type PlanetId = "capture" | "cinema" | "war-room" | "feed";

export type CaptureMoonId = "sample-clips" | "upload-video";
export type CinemaMoonId = "watch-ab" | "safezone-share";
export type WarRoomMoonId =
  | "live-clips"
  | "approvals"
  | "sponsors-roi"
  | "fan-crm";
export type FeedMoonId = "for-you" | "following" | "post-reel";

export type MoonId =
  | CaptureMoonId
  | CinemaMoonId
  | WarRoomMoonId
  | FeedMoonId;

export type PlanetShaderStyle =
  | "volcanic_volt"
  | "liquid_cyan"
  | "ringed_soundwave"
  | "metallic_ember"
  | "pulse_feed";

export interface SolarMoonConfig {
  id: MoonId;
  planetId: PlanetId;
  label: string;
  shortTag: string;
  subtitle: string;
  accent: string;
  orbitRadius: number;
  radius: number;
  angleOffset: number;
  orbitSpeed: number;
  inclination: number;
}

export interface SolarPlanetConfig {
  id: PlanetId;
  code: string;
  label: string;
  subtitle: string;
  accent: string;
  secondaryAccent: string;
  atmosphereColor: string;
  shaderStyle: PlanetShaderStyle;
  orbitRadius: number;
  radius: number;
  initialAngle: number;
  orbitSpeed: number;
  orbitTilt: number;
  axialTilt: number;
  rings?: Array<{
    innerRadius: number;
    outerRadius: number;
    tiltX: number;
    tiltZ: number;
    colorA: string;
    colorB: string;
    opacity: number;
  }>;
  moons: SolarMoonConfig[];
}

export const SOLAR_PLANETS: SolarPlanetConfig[] = [
  {
    id: "capture",
    code: "01",
    label: "CAPTURE & UPLOAD",
    subtitle: "Stage Clips, Upload & Studio Sound",
    accent: "#D9FF00",
    secondaryAccent: "#181C24",
    atmosphereColor: "#D9FF00",
    shaderStyle: "volcanic_volt",
    orbitRadius: 6.5,
    radius: 1.06,
    initialAngle: 0.72,
    orbitSpeed: 0.026,
    orbitTilt: 0.04,
    axialTilt: 0.22,
    moons: [
      {
        id: "sample-clips",
        planetId: "capture",
        label: "Sample Clips",
        shortTag: "01A",
        subtitle: "1-tap concert stage captures",
        accent: "#D9FF00",
        orbitRadius: 2.05,
        radius: 0.27,
        angleOffset: 0.35,
        orbitSpeed: 0.28,
        inclination: 0.16,
      },
      {
        id: "upload-video",
        planetId: "capture",
        label: "Upload Video",
        shortTag: "01B",
        subtitle: "Any concert MP4 or phone clip",
        accent: "#F7F7F2",
        orbitRadius: 2.85,
        radius: 0.24,
        angleOffset: 3.35,
        orbitSpeed: 0.21,
        inclination: -0.14,
      },
    ],
  },
  {
    id: "cinema",
    code: "02",
    label: "REEL CINEMA",
    subtitle: "9:16 Playback, A/B Switch & Safe-Zone",
    accent: "#FF2A85",
    secondaryAccent: "#00E5FF",
    atmosphereColor: "#FF2A85",
    shaderStyle: "ringed_soundwave",
    orbitRadius: 9.3,
    radius: 1.3,
    initialAngle: 2.38,
    orbitSpeed: 0.022,
    orbitTilt: 0.06,
    axialTilt: 0.34,
    rings: [
      {
        innerRadius: 1.62,
        outerRadius: 2.86,
        tiltX: 1.18,
        tiltZ: -0.24,
        colorA: "#FF2A85",
        colorB: "#00E5FF",
        opacity: 0.82,
      },
    ],
    moons: [
      {
        id: "watch-ab",
        planetId: "cinema",
        label: "Watch & A/B Audition",
        shortTag: "02A",
        subtitle: "Raw phone mic vs mastered reel",
        accent: "#FF2A85",
        orbitRadius: 3.25,
        radius: 0.29,
        angleOffset: 0.45,
        orbitSpeed: 0.24,
        inclination: 0.14,
      },
      {
        id: "safezone-share",
        planetId: "cinema",
        label: "Safe-Zone & Share",
        shortTag: "02B",
        subtitle: "870x1360 HUD, caption & MP4 export",
        accent: "#00E5FF",
        orbitRadius: 4.0,
        radius: 0.25,
        angleOffset: 3.45,
        orbitSpeed: 0.18,
        inclination: -0.2,
      },
    ],
  },
  {
    id: "war-room",
    code: "03",
    label: "WAR ROOM",
    subtitle: "Supercut, Approvals, ROI & CRM",
    accent: "#FF4D1C",
    secondaryAccent: "#1D202A",
    atmosphereColor: "#FF4D1C",
    shaderStyle: "metallic_ember",
    orbitRadius: 12.1,
    radius: 1.2,
    initialAngle: 3.92,
    orbitSpeed: 0.019,
    orbitTilt: -0.04,
    axialTilt: -0.22,
    rings: [
      {
        innerRadius: 1.5,
        outerRadius: 1.98,
        tiltX: 1.32,
        tiltZ: 0.32,
        colorA: "#FF4D1C",
        colorB: "#F7F7F2",
        opacity: 0.68,
      },
      {
        innerRadius: 2.15,
        outerRadius: 2.42,
        tiltX: 1.04,
        tiltZ: -0.45,
        colorA: "#D9FF00",
        colorB: "#FF4D1C",
        opacity: 0.48,
      },
    ],
    moons: [
      {
        id: "live-clips",
        planetId: "war-room",
        label: "Live Clips & Supercut",
        shortTag: "03A",
        subtitle: "Multiview feed & multi-angle stitch",
        accent: "#FF4D1C",
        orbitRadius: 2.85,
        radius: 0.27,
        angleOffset: 0.2,
        orbitSpeed: 0.25,
        inclination: 0.18,
      },
      {
        id: "approvals",
        planetId: "war-room",
        label: "Approvals Queue",
        shortTag: "03B",
        subtitle: "Artist gates & <70% review queue",
        accent: "#D9FF00",
        orbitRadius: 3.45,
        radius: 0.24,
        angleOffset: 1.75,
        orbitSpeed: 0.2,
        inclination: -0.15,
      },
      {
        id: "sponsors-roi",
        planetId: "war-room",
        label: "Sponsors & ROI",
        shortTag: "03C",
        subtitle: "Brand visibility & EMV simulator",
        accent: "#00E5FF",
        orbitRadius: 4.05,
        radius: 0.25,
        angleOffset: 3.3,
        orbitSpeed: 0.17,
        inclination: 0.22,
      },
      {
        id: "fan-crm",
        planetId: "war-room",
        label: "Fan CRM",
        shortTag: "03D",
        subtitle: "Artist-tagged leads & CSV export",
        accent: "#FF2A85",
        orbitRadius: 4.6,
        radius: 0.23,
        angleOffset: 4.85,
        orbitSpeed: 0.14,
        inclination: -0.22,
      },
    ],
  },
  {
    id: "feed",
    code: "04",
    label: "PULSE FEED",
    subtitle: "Community Reels & Live Drops",
    accent: "#00E5FF",
    secondaryAccent: "#D9FF00",
    atmosphereColor: "#00E5FF",
    shaderStyle: "pulse_feed",
    orbitRadius: 14.9,
    radius: 1.24,
    initialAngle: 5.52,
    orbitSpeed: 0.017,
    orbitTilt: 0.05,
    axialTilt: 0.26,
    rings: [
      {
        innerRadius: 1.52,
        outerRadius: 2.34,
        tiltX: 1.22,
        tiltZ: 0.22,
        colorA: "#00E5FF",
        colorB: "#D9FF00",
        opacity: 0.78,
      },
    ],
    moons: [
      {
        id: "for-you",
        planetId: "feed",
        label: "FOR YOU",
        shortTag: "04A",
        subtitle: "Curated vertical concert drops",
        accent: "#D9FF00",
        orbitRadius: 2.75,
        radius: 0.27,
        angleOffset: 0.3,
        orbitSpeed: 0.26,
        inclination: 0.18,
      },
      {
        id: "following",
        planetId: "feed",
        label: "FOLLOWING",
        shortTag: "04B",
        subtitle: "Reels from creators you follow",
        accent: "#00E5FF",
        orbitRadius: 3.45,
        radius: 0.25,
        angleOffset: 2.4,
        orbitSpeed: 0.2,
        inclination: -0.16,
      },
      {
        id: "post-reel",
        planetId: "feed",
        label: "POST REEL",
        shortTag: "04C",
        subtitle: "Publish a mastered reel to feed",
        accent: "#FF4D1C",
        orbitRadius: 4.1,
        radius: 0.24,
        angleOffset: 4.5,
        orbitSpeed: 0.16,
        inclination: 0.2,
      },
    ],
  },
];

export function getPlanetConfig(id: PlanetId): SolarPlanetConfig {
  return SOLAR_PLANETS.find((p) => p.id === id) ?? SOLAR_PLANETS[0];
}

export function getMoonConfig(
  planetId: PlanetId,
  moonId: MoonId
): SolarMoonConfig | null {
  const planet = getPlanetConfig(planetId);
  return planet.moons.find((m) => m.id === moonId) ?? null;
}
