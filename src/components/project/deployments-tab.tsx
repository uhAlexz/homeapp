"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Layers, Plus } from "@/components/icons";
import { EmptyState } from "@/components/projects/parts";
import { writeSearchParams } from "@/components/projects/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-client";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { StackView } from "@/lib/stacks/service";
import { cn } from "@/lib/utils";
import { DeploymentLog, type DeploymentLogTarget } from "./deployment-log";
import { useProject } from "./project-context";
import {
  DeploymentDuration,
  DeploymentStatusDot,
  deploymentStatusLabel,
  ErrorCallout,
  hasComposeFile,
  projectHref,
  RelativeTime,
  toastApiError,
  triggerLabel,
} from "./shared";
import { useProjectDeployments, type ProjectDeployment } from "./use-project-deployments";

const ALL = "all";

/**
 * Deployments tab: every deployment of the project's stacks (filter by stack), and the live log
 * of the selected one. `?deployment=<id>` selects (new-project / template flows land here),
 * `?stack=<id>` filters.
 */
export function DeploymentsTab() {
  const { detail, refresh } = useProject();
  const searchParams = useSearchParams();
  const selectedParam = searchParams.get("deployment");
  const stackFilter = searchParams.get("stack") ?? ALL;
  const { deployments, error, reload } = useProjectDeployments({ limit: 50 });
  const [extra, setExtra] = useState<DeploymentLogTarget | null>(null);
  const [extraError, setExtraError] = useState<{ message: string; hint?: string } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const slug = detail.project.slug;

  const visible = useMemo(
    () => (deployments ?? []).filter((d) => stackFilter === ALL || d.stackId === stackFilter),
    [deployments, stackFilter],
  );

  const fromList = selectedParam ? (deployments ?? []).find((d) => d.id === selectedParam) : undefined;

  // Deep link to a deployment that isn't in the recent list (older, or another project): fetch it.
  useEffect(() => {
    if (!selectedParam || deployments === null || fromList) return;
    let cancelled = false;
    void apiFetch<{ deployment: DeploymentView; stack: StackView }>(
      `/api/deployments/${encodeURIComponent(selectedParam)}`,
    ).then((out) => {
      if (cancelled) return;
      if (out.ok) {
        setExtra({ ...out.data.deployment, stackName: out.data.stack.name });
        setExtraError(null);
      } else if (out.status !== 401) {
        setExtra(null);
        setExtraError({
          message: out.status === 404 ? "That deployment doesn't exist anymore." : out.error,
          hint: out.status === 404 ? "It may have been removed with its stack. Pick one from the list." : out.hint,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedParam, deployments, fromList]);

  const selected: DeploymentLogTarget | null =
    fromList ??
    (selectedParam && extra?.id === selectedParam ? extra : null) ??
    (!selectedParam ? (visible[0] ?? null) : null);

  const selectedStack = selected ? detail.stacks.find((s) => s.id === selected.stackId) : undefined;

  function select(id: string) {
    writeSearchParams((p) => p.set("deployment", id));
    // On phones the log sits under the list: bring it into view.
    if (window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => logRef.current?.scrollIntoView({ block: "start" }));
    }
  }

  function setFilter(value: string) {
    writeSearchParams((p) => {
      if (value === ALL) p.delete("stack");
      else p.set("stack", value);
    });
  }

  const cancel = useCallback(
    async (d: DeploymentLogTarget) => {
      const out = await apiFetch<{ deployment: DeploymentView }>(
        `/api/deployments/${encodeURIComponent(d.id)}/cancel`,
        { method: "POST" },
      );
      if (out.ok) toast.success("Cancelling the deployment");
      else toastApiError(out, "Couldn't cancel the deployment.");
      await reload();
    },
    [reload],
  );

  const redeploy = useCallback(
    async (d: DeploymentLogTarget) => {
      const stack = detail.stacks.find((s) => s.id === d.stackId);
      const out = await apiFetch<{ deployment: DeploymentView }>(
        `/api/stacks/${encodeURIComponent(d.stackId)}/actions`,
        { json: { action: "redeploy" } },
      );
      if (!out.ok) {
        toastApiError(out, `Couldn't redeploy ${stack?.name ?? "the stack"}.`);
        return;
      }
      toast.success(`Redeploying ${stack?.name ?? "the stack"}`);
      writeSearchParams((p) => p.set("deployment", out.data.deployment.id));
      await Promise.all([reload(), refresh()]);
    },
    [detail.stacks, reload, refresh],
  );

  if (detail.stacks.length === 0) {
    return (
      <EmptyState
        icon={Layers}
        title="No deployments yet"
        description="Deployments appear once the project has a stack. Add one to deploy it."
        action={
          <Button asChild className="h-9 gap-1.5 max-md:h-11">
            <Link href={`${projectHref(slug, "containers")}?add=1`}>
              <Plus size={16} aria-hidden />
              Add a stack
            </Link>
          </Button>
        }
      />
    );
  }

  // The log column only renders when it has content — with an empty history (or a filter
  // that matched nothing) a dashed "Pick a deployment" box would be a dead area.
  const showLogColumn =
    selected !== null || extraError !== null || deployments === null || (!!selectedParam && !extra) || visible.length > 0;

  return (
    <div
      className={cn("grid min-w-0 gap-5", showLogColumn && "lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]")}
      data-testid="project-deployments"
    >
      <section aria-labelledby="deployments-title" className="min-w-0 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="deployments-title" className="text-base font-medium">
            Deployments
          </h2>
          {detail.stacks.length > 1 ? (
            <Select value={stackFilter} onValueChange={setFilter}>
              <SelectTrigger aria-label="Filter by stack" className="h-8! w-44 max-md:h-11!" data-testid="deployments-stack-filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectItem value={ALL}>All stacks</SelectItem>
                {detail.stacks.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        {error ? (
          <ErrorCallout
            message={error.message}
            hint={error.hint ?? "Check that Home is reachable, then try again."}
            action={
              <Button variant="outline" size="sm" className="h-7 max-md:h-11" onClick={() => void reload()}>
                Try again
              </Button>
            }
          />
        ) : null}

        {deployments === null ? (
          <div className="space-y-2" aria-busy="true">
            <span className="sr-only">Loading deployments</span>
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 text-center">
            <p className="text-sm font-medium">No deployments yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {stackFilter !== ALL
                ? "This stack hasn't been deployed from Home. Redeploy it to see the log here."
                : "Use Redeploy in the header to run the first deployment."}
            </p>
          </div>
        ) : (
          <ul className="space-y-1.5" aria-label="Deployment history">
            {visible.map((d) => (
              <DeploymentRow
                key={d.id}
                deployment={d}
                selected={selected?.id === d.id}
                showStack={detail.stacks.length > 1}
                onSelect={() => select(d.id)}
              />
            ))}
          </ul>
        )}
      </section>

      {showLogColumn ? (
        <div ref={logRef} className="min-w-0 scroll-mt-4">
          {selected ? (
            <DeploymentLog
              key={selected.id}
              deployment={{ ...selected, stackName: selected.stackName ?? selectedStack?.name }}
              canRedeploy={!!selectedStack && hasComposeFile(selectedStack)}
              redeployReason={
                !selectedStack ? "This stack no longer exists" : !hasComposeFile(selectedStack) ? "This stack has no compose file" : null
              }
              onCancel={() => cancel(selected)}
              onRedeploy={() => redeploy(selected)}
              onFinished={() => void Promise.all([reload(), refresh()])}
            />
          ) : extraError ? (
            <ErrorCallout title="Couldn't open that deployment" message={extraError.message} hint={extraError.hint} />
          ) : deployments === null || (selectedParam && !extra) ? (
            <Skeleton className="h-96 w-full rounded-lg" />
          ) : (
            <div className="flex min-h-60 items-center justify-center rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
              Pick a deployment to see its log.
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function DeploymentRow({
  deployment: d,
  selected,
  showStack,
  onSelect,
}: {
  deployment: ProjectDeployment;
  selected: boolean;
  showStack: boolean;
  onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        data-testid={`deployment-row-${d.id}`}
        className={cn(
          "flex w-full min-w-0 items-start gap-3 rounded-lg border px-3 py-2.5 text-left outline-none transition-colors duration-150 ease-standard focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
          selected ? "border-foreground/40 bg-accent/50" : "border-border bg-card hover:bg-accent/40",
        )}
      >
        <DeploymentStatusDot status={d.status} className="mt-1.5" />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm text-foreground">{d.summary ?? deploymentStatusLabel(d.status)}</span>
            <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
              {triggerLabel(d.trigger)}
            </Badge>
          </span>
          {d.commitMessage || d.commitSha ? (
            <span className="block truncate text-xs text-muted-foreground">
              {d.commitSha ? <code className="mr-1.5 font-mono">{d.commitSha.slice(0, 7)}</code> : null}
              {d.commitMessage}
            </span>
          ) : null}
          <span className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            {showStack ? <span className="truncate">{d.stackName}</span> : null}
            <RelativeTime value={d.startedAt as Date | string} />
            <DeploymentDuration deployment={d} />
          </span>
        </span>
      </button>
    </li>
  );
}
