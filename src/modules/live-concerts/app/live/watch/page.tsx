import { LiveWatchPage } from "@/modules/live-concerts/client/LiveWatchPage";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Watch Lives — EncoreCut",
};

export default function Page() {
  return <LiveWatchPage />;
}
