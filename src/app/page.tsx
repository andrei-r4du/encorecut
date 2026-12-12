import { loadSolarAppBootstrap } from "@/lib/server-bootstrap";
import { EncoreCutSolarApp } from "@/components/EncoreCutSolarApp";
import { OnboardingTour } from "@/components/OnboardingTour";
import type { FeedTab } from "@/lib/social/schema";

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
  const [data, resolvedParams] = await Promise.all([
    loadSolarAppBootstrap(),
    searchParams ?? Promise.resolve<HomeSearchParams>({}),
  ]);

  const universeParam =
    firstParam(resolvedParams.universe)?.trim().toLowerCase() || "encore-core";
  const planetParam = firstParam(resolvedParams.planet)?.trim().toLowerCase();
  const postParam = firstParam(resolvedParams.post)?.trim() || null;
  const tabParam = firstParam(resolvedParams.tab)?.trim().toLowerCase();
  const moonParam = firstParam(resolvedParams.moon)?.trim().toLowerCase();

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
    <div>
      <OnboardingTour />
      <EncoreCutSolarApp
        timetable={data.timetable}
        initialJobs={data.initialJobs}
        initialArtists={data.initialArtists}
        initialSupercuts={data.initialSupercuts}
        systemStatus={data.systemStatus}
        initialStageQr="main_stage"
        initialUniverseId={universeParam}
        initialPlanet={initialPlanet}
        initialMoon={initialMoon}
        initialFeedTab={initialFeedTab}
        initialFocusPostId={postParam}
      />
    </div>
  );
}
