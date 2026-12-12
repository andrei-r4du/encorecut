import { LiveConcertsPage } from "@/modules/live-concerts/client/LiveConcertsPage";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Live Concerts — EncoreCut",
};

export default function Page() {
  return <LiveConcertsPage />;
}
