import { headers } from "next/headers";
import { loadSolarAppBootstrap } from "@/lib/server-bootstrap";
import { isWarRoomOperator } from "@/lib/social/auth";
import { getStageByQr } from "@/lib/timetable";
import { EncoreCutSolarApp } from "@/components/EncoreCutSolarApp";
import { redactClipJobsForSsr } from "@/components/security/sanitize";

export const dynamic = "force-dynamic";

export default async function StageEntryPage({
  params,
}: {
  params: Promise<{ stageQr: string }>;
}) {
  const { stageQr } = await params;
  let decodedQr = stageQr;
  try {
    decodedQr = decodeURIComponent(stageQr);
  } catch {
    decodedQr = stageQr;
  }
  const stage = getStageByQr(decodedQr);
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
      initialStageQr={stage.stage_qr}
      initialPlanet="capture"
      initialMoon="sample-clips"
    />
  );
}
