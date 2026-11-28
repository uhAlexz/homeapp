"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Logs, Plus } from "@/components/icons";
import { LogsPanel } from "@/components/projects/logs-viewer";
import { EmptyState } from "@/components/projects/parts";
import { writeSearchParams } from "@/components/projects/shared";
import { Button } from "@/components/ui/button";
import { useProject } from "./project-context";
import { projectHref } from "./shared";

/**
 * Container logs for the whole project (every stack + assigned containers). `?container=<id|name>`
 * picks the container; defaults to the first running one.
 */
export function LogsTab() {
  const { detail } = useProject();
  const searchParams = useSearchParams();
  const wanted = searchParams.get("container");
  const containers = detail.group?.containers ?? [];

  if (containers.length === 0) {
    return (
      <EmptyState
        icon={Logs}
        title="No logs to show"
        description="This project has no containers yet. Deploy a stack or assign containers, then come back for their logs."
        action={
          <Button asChild className="h-9 gap-1.5 max-md:h-11">
            <Link href={projectHref(detail.project.slug, "containers")}>
              <Plus size={16} aria-hidden />
              Go to containers
            </Link>
          </Button>
        }
      />
    );
  }

  const selected =
    containers.find((c) => c.id === wanted || c.name === wanted)?.id ??
    containers.find((c) => c.state === "running")?.id ??
    containers[0].id;

  return (
    <div className="flex h-[calc(100dvh-16rem)] min-h-[28rem] flex-col" data-testid="project-logs">
      <LogsPanel
        containers={containers}
        selected={selected}
        onSelect={(id) => writeSearchParams((p) => p.set("container", id))}
      />
    </div>
  );
}
