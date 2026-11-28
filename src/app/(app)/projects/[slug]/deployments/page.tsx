import { Suspense } from "react";
import { DeploymentsTab } from "@/components/project/deployments-tab";
import { TabSkeleton } from "@/components/project/tab-skeleton";

/** Deployment history + live log. `?deployment=<id>` selects one, `?stack=<id>` filters. */
export default function ProjectDeploymentsPage() {
  return (
    <Suspense fallback={<TabSkeleton />}>
      <DeploymentsTab />
    </Suspense>
  );
}
