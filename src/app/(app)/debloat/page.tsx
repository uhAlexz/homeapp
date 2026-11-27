import { DebloatView } from "@/components/debloat/debloat-view";
import { isDemoMode } from "@/lib/docker";

export const dynamic = "force-dynamic";

export const metadata = { title: "Debloat" };

/** PageHeader + PageBody are rendered by DebloatView (its "Scan again" action is client state). */
export default function DebloatPage() {
  return <DebloatView demoMode={isDemoMode()} />;
}
