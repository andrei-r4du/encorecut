import { loadSolarAppBootstrap } from "@/lib/server-bootstrap";
import { EncoreCutSolarApp } from "@/components/EncoreCutSolarApp";

export const dynamic = "force-dynamic";

export default async function WarRoomPage() {
  const data = await loadSolarAppBootstrap();

  return (
    <EncoreCutSolarApp
      timetable={data.timetable}
      initialJobs={data.initialJobs}
      initialArtists={data.initialArtists}
      initialSupercuts={data.initialSupercuts}
      systemStatus={data.systemStatus}
      initialStageQr="main_stage"
      initialPlanet="war-room"
      initialMoon={null}
    />
  );
}
