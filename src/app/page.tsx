import { headers } from "next/headers";
import { loadSolarAppBootstrap } from "@/lib/server-bootstrap";
import { isWarRoomOperator } from "@/lib/social/auth";
import { EncoreCutSolarApp } from "@/components/EncoreCutSolarApp";
import type { FeedTab } from "@/lib/social/schema";
import {
  redactClipJobsForSsr,
  sanitizeIdParam,
  sanitizeSlugParam,
} from "@/components/security/sanitize";

export const dynamic = "force-dynamic";

type HomeSearchParams = {
  universe?: string | string[];
  planet?: string | string[];
  post?: string | string[];
  tab?: string | string[];
  moon?: string | string[];
};

interface HomePageProps {
  searchParams?: Promise<HomeSearchParams>;
}

function firstParam(val: string | string[] | undefined): string | null {
  if (!val) return null;
  return Array.isArray(val) ? (val[0] ?? null) : val;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const [data, resolvedParams, reqHeaders] = await Promise.all([
    loadSolarAppBootstrap(),
    searchParams ?? Promise.resolve<HomeSearchParams>({}),
    headers(),
  ]);
  const canViewPii = isWarRoomOperator(
    new Request("http://localhost", { headers: reqHeaders })
  );
  const initialJobs = redactClipJobsForSsr(data.initialJobs, canViewPii);

  const universeParam =
    sanitizeSlugParam(firstParam(resolvedParams.universe)) ?? "encore-core";
  const planetParam = sanitizeSlugParam(firstParam(resolvedParams.planet));
  const postParam = sanitizeIdParam(firstParam(resolvedParams.post));
  const tabParam = sanitizeSlugParam(firstParam(resolvedParams.tab));
  const moonParam = sanitizeSlugParam(firstParam(resolvedParams.moon));

  let initialPlanet: string | null = null;
  let initialMoon: string | null = null;
  let initialFeedTab: FeedTab = "foryou";

  const isCoreUniverse = universeParam === "encore-core";

  const isFeedDeepLink =
    isCoreUniverse &&
    (planetParam === "feed" ||
      Boolean(postParam) ||
      tabParam === "following" ||
      tabParam === "foryou" ||
      tabParam === "trending" ||
      moonParam === "for-you" ||
      moonParam === "following" ||
      moonParam === "post-reel");

  if (isFeedDeepLink) {
    initialPlanet = "feed";
    if (moonParam === "post-reel") {
      initialMoon = "post-reel";
    } else if (tabParam === "following" || moonParam === "following") {
      initialMoon = "following";
      initialFeedTab = "following";
    } else if (tabParam === "trending") {
      initialMoon = "for-you";
      initialFeedTab = "trending";
    } else {
      initialMoon = "for-you";
      initialFeedTab = "foryou";
    }
  } else if (isCoreUniverse && planetParam) {
    if (
      planetParam === "capture" ||
      planetParam === "cinema" ||
      planetParam === "war-room" ||
      planetParam === "audio-lab"
    ) {
      initialPlanet = planetParam;
      if (
        planetParam === "capture" &&
        (moonParam === "sample-clips" || moonParam === "upload-video")
      ) {
        initialMoon = moonParam;
      } else if (
        planetParam === "cinema" &&
        (moonParam === "watch-ab" || moonParam === "safezone-share")
      ) {
        initialMoon = moonParam;
      } else if (
        planetParam === "war-room" &&
        (moonParam === "live-clips" ||
          moonParam === "approvals" ||
          moonParam === "sponsors-roi" ||
          moonParam === "fan-crm")
      ) {
        initialMoon = moonParam;
      } else if (moonParam) {
        initialMoon = moonParam;
      }
    }
  } else if (!isCoreUniverse) {
    initialPlanet = planetParam || null;
    initialMoon = moonParam || null;
  }

  return (
    <EncoreCutSolarApp
      timetable={data.timetable}
      initialJobs={initialJobs}
      initialArtists={data.initialArtists}
      initialSupercuts={data.initialSupercuts}
      systemStatus={data.systemStatus}
      initialStageQr="main_stage"
      initialUniverseId={universeParam}
      initialPlanet={initialPlanet}
      initialMoon={initialMoon}
      initialFeedTab={initialFeedTab}
      initialFocusPostId={postParam}
      enableOnboarding
    />
  );
}
