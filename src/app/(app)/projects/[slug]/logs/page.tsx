import { Suspense } from "react";
import { LogsTab } from "@/components/project/logs-tab";
import { TabSkeleton } from "@/components/project/tab-skeleton";

/** Container logs across the project's stacks. `?container=<id|name>` preselects one. */
export default function ProjectLogsPage() {
  return (
    <Suspense fallback={<TabSkeleton rows={1} />}>
      <LogsTab />
    </Suspense>
  );
}
