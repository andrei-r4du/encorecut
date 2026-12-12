import { loadSolarAppBootstrap } from "@/lib/server-bootstrap";
import { getStageByQr } from "@/lib/timetable";
import { EncoreCutSolarApp } from "@/components/EncoreCutSolarApp";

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
  const data = await loadSolarAppBootstrap();

  return (
    <EncoreCutSolarApp
      timetable={data.timetable}
      initialJobs={data.initialJobs}
      initialArtists={data.initialArtists}
      initialSupercuts={data.initialSupercuts}
      systemStatus={data.systemStatus}
      initialStageQr={stage.stage_qr}
      initialPlanet="capture"
      initialMoon="sample-clips"
    />
  );
}
