import { headers } from "next/headers";
import { loadSolarAppBootstrap } from "@/lib/server-bootstrap";
import { isWarRoomOperator } from "@/lib/social/auth";
import { EncoreCutSolarApp } from "@/components/EncoreCutSolarApp";
import { redactClipJobsForSsr } from "@/components/security/sanitize";

export const dynamic = "force-dynamic";

export default async function WarRoomPage() {
  const [data, reqHeaders] = await Promise.all([
    loadSolarAppBootstrap(),
    headers(),
  ]);
  const canViewPii = isWarRoomOperator(
    new Request("http://localhost", { headers: reqHeaders })
  );
  const initialJobs = redactClipJobsForSsr(data.initialJobs, canViewPii);

  return (
    <EncoreCutSolarApp
      timetable={data.timetable}
      initialJobs={initialJobs}
      initialArtists={data.initialArtists}
      initialSupercuts={data.initialSupercuts}
      systemStatus={data.systemStatus}
      initialStageQr="main_stage"
      initialPlanet="war-room"
      initialMoon={null}
    />
  );
}
