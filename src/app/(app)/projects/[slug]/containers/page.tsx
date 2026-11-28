import { Suspense } from "react";
import { ContainersTab } from "@/components/project/containers-tab";
import { TabSkeleton } from "@/components/project/tab-skeleton";

/** Stacks + containers; `?add=` opens the add-stack dialog, `?assign=1` the assignment dialog. */
export default function ProjectContainersPage() {
  return (
    <Suspense fallback={<TabSkeleton />}>
      <ContainersTab />
    </Suspense>
  );
}
