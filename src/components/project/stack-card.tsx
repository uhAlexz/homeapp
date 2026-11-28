"use client";

import { useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useContextMenuItems } from "@/components/context-menu";
import { Copy, Download, Layers, More, Restart, Start, Stop } from "@/components/icons";
import { ContainersTable } from "@/components/projects/containers-table";
import { ActionTooltip, CopyButton, Spinner } from "@/components/projects/parts";
import { copyText, type ContainerAction } from "@/components/projects/shared";
import { testIdFor } from "@/components/projects/testid";
import { StatusDot, statusLabel } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ContainerSummary } from "@/lib/docker/types";
import { useProject } from "./project-context";
import {
  DeploymentStatusDot,
  deploymentHref,
  deploymentStatusLabel,
  hasComposeFile,
  projectHref,
  RelativeTime,
  runningText,
  SOURCE_LABEL,
  stackContainers,
  type ProjectStack,
} from "./shared";
import type { StackAction } from "./use-project-actions";
import { StackSourceCard } from "./git/stack-source-card";
import { StackUpdateChip } from "./stack-update-chip";

export function StackCard({
  stack,
  pending,
  onStackAction,
  onContainerAction,
}: {
  stack: ProjectStack;
  /** Map from useProjectActions(): `stack:<id>` / `container:<id>` → action. */
  pending: Record<string, string>;
  onStackAction: (stack: ProjectStack, action: StackAction | "stop") => void;
  onContainerAction: (container: ContainerSummary, action: ContainerAction) => void;
}) {
  const { detail } = useProject();
  const router = useRouter();
  const slug = detail.project.slug;
  const containers = stackContainers(detail, stack);
  const summary = stack.summary;
  const status = summary?.status ?? "empty";
  const stackPending = pending[`stack:${stack.id}`];
  const canCompose = hasComposeFile(stack);
  const anyRunning = containers.some((c) => c.state === "running" || c.state === "restarting");
  const headerRef = useRef<HTMLElement>(null);
  const latest = summary?.latestDeployment ?? null;

  // ContainersTable treats any value as "busy"; the `${action}:${id}` form shows the row spinner.
  const containerPending =
    containers
      .map((c) => (pending[`container:${c.id}`] ? `${pending[`container:${c.id}`]}:${c.id}` : null))
      .find(Boolean) ?? (stackPending ? `stack:${stack.id}` : null);

  const reasons = {
    up: canCompose ? null : containers.length === 0 ? "No compose file and no containers" : null,
    restart: containers.length === 0 ? "No containers to restart" : null,
    stop: anyRunning ? null : "Nothing is running",
    redeploy: canCompose ? null : "Needs a compose file",
    pull: canCompose ? null : "Needs a compose file",
  } as const;

  async function copyComposeProject() {
    if (await copyText(stack.composeProject)) toast.success("Copied compose project name");
  }

  useContextMenuItems(
    headerRef,
    () => [
      { label: "Redeploy", icon: Layers, disabled: !!stackPending || !!reasons.redeploy, hint: reasons.redeploy ?? undefined, onSelect: () => onStackAction(stack, "redeploy") },
      { label: "Start", icon: Start, disabled: !!stackPending || !!reasons.up, onSelect: () => onStackAction(stack, "up") },
      { label: "Restart", icon: Restart, disabled: !!stackPending || !!reasons.restart, onSelect: () => onStackAction(stack, "restart") },
      { label: "Stop", icon: Stop, disabled: !!stackPending || !!reasons.stop, onSelect: () => onStackAction(stack, "stop") },
      { type: "separator" },
      { label: "View deployments", icon: Layers, onSelect: () => router.push(projectHref(slug, "deployments") + `?stack=${encodeURIComponent(stack.id)}`) },
      { label: "Copy compose project name", icon: Copy, onSelect: () => void copyComposeProject() },
    ],
    { label: stack.name },
  );

  const emptyHint = canCompose
    ? stack.managed
      ? "Nothing from this stack exists yet. Redeploy to create its containers."
      : "Nothing from this compose project exists yet. Start it to create the containers."
    : `No containers with the compose project label ${stack.composeProject} exist yet.`;

  return (
    <article
      id={`stack-${stack.slug}`}
      data-testid={`stack-card-${testIdFor(stack.slug)}`}
      aria-labelledby={`stack-${stack.slug}-title`}
      aria-busy={stackPending ? true : undefined}
      className="relative min-w-0 scroll-mt-4 rounded-xl border border-border bg-card"
    >
      <StatusDot status={status} label={statusLabel(status)} className="absolute -top-1 -right-1 ring-4 ring-background" />

      <header ref={headerRef} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 id={`stack-${stack.slug}-title`} className="truncate text-sm font-medium text-foreground">
              {stack.name}
            </h3>
            <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
              {SOURCE_LABEL[stack.source]}
            </Badge>
            {!canCompose ? (
              <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground" title="Home only sees this stack's containers">
                No compose file
              </Badge>
            ) : (
              <StackUpdateChip
                stackId={stack.id}
                stackName={stack.name}
                disabled={!!reasons.redeploy}
                pending={stackPending === "redeploy"}
                onUpdate={() => onStackAction(stack, "redeploy")}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="tabular-nums">{runningText(summary?.runningCount ?? 0, summary?.containerCount ?? containers.length)}</span>
            <span className="inline-flex min-w-0 items-center gap-0.5">
              <code className="truncate font-mono" data-context-copy={stack.composeProject} data-context-copy-label="Copy compose project name">
                {stack.composeProject}
              </code>
              <CopyButton value={stack.composeProject} label="Copy compose project name" />
            </span>
            {latest ? (
              <Link
                href={deploymentHref(slug, latest.id)}
                className="inline-flex items-center gap-1.5 rounded hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <DeploymentStatusDot status={latest.status} className="size-2" />
                <span>{deploymentStatusLabel(latest.status)}</span>
                <RelativeTime value={latest.startedAt} />
              </Link>
            ) : null}
          </div>
          {stack.composePath ? (
            <code
              className="block max-w-full truncate font-mono text-xs text-muted-foreground"
              title={stack.composePath}
              data-context-copy={stack.composePath}
              data-context-copy-label="Copy compose file path"
            >
              {stack.composePath}
            </code>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <ActionTooltip reason={stackPending ? null : reasons.redeploy}>
            {(describedBy) => (
              <Button
                variant="outline"
                className="h-8 gap-1.5 px-3 active:scale-[0.97] max-md:h-11"
                aria-describedby={describedBy}
                disabled={!!stackPending || !!reasons.redeploy}
                onClick={() => onStackAction(stack, "redeploy")}
                data-testid={`stack-action-redeploy-${testIdFor(stack.slug)}`}
              >
                {stackPending === "redeploy" ? <Spinner /> : <Layers size={14} aria-hidden />}
                Redeploy
              </Button>
            )}
          </ActionTooltip>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="size-8 max-md:size-11"
                aria-label={`More actions for ${stack.name}`}
              >
                {stackPending && stackPending !== "redeploy" ? <Spinner /> : <More size={16} aria-hidden />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{stack.name}</DropdownMenuLabel>
              <MenuAction label="Start" icon={Start} reason={reasons.up} busy={!!stackPending} onSelect={() => onStackAction(stack, "up")} />
              <MenuAction label="Restart" icon={Restart} reason={reasons.restart} busy={!!stackPending} onSelect={() => onStackAction(stack, "restart")} />
              <MenuAction label="Stop" icon={Stop} reason={reasons.stop} busy={!!stackPending} onSelect={() => onStackAction(stack, "stop")} />
              <MenuAction label="Pull images" icon={Download} reason={reasons.pull} busy={!!stackPending} onSelect={() => onStackAction(stack, "pull")} />
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href={`${projectHref(slug, "deployments")}?stack=${encodeURIComponent(stack.id)}`}>
                  <Layers size={16} aria-hidden />
                  View deployments
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void copyComposeProject()}>
                <Copy size={16} aria-hidden />
                Copy compose project name
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {stack.source === "git" && stack.git ? <StackSourceCard stack={stack} /> : null}

      <div className="border-t border-border p-4">
        <ContainersTable
          containers={containers}
          pending={containerPending}
          onAction={(action, c) => onContainerAction(c, action)}
          onLogs={(c) => router.push(`${projectHref(slug, "logs")}?container=${encodeURIComponent(c.id)}`)}
          emptyTitle="No containers yet"
          emptyHint={emptyHint}
        />
      </div>
    </article>
  );
}

function MenuAction({
  label,
  icon: Icon,
  reason,
  busy,
  onSelect,
}: {
  label: string;
  icon: typeof Start;
  reason: string | null;
  busy: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem disabled={busy || reason !== null} onSelect={onSelect}>
      <Icon size={16} aria-hidden />
      {label}
      {reason && !busy ? <span className="ml-auto text-xs text-muted-foreground">{reason}</span> : null}
    </DropdownMenuItem>
  );
}
