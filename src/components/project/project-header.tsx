"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { AppIcon } from "@/components/app-icon";
import { useContextMenuItems } from "@/components/context-menu";
import { ActionTooltip, Spinner } from "@/components/projects/parts";
import { copyText } from "@/components/projects/shared";
import { useBreadcrumbs } from "@/components/shell/breadcrumbs";
import {
  Copy,
  Layers,
  Logs,
  More,
  Restart,
  Start,
  Stop,
  Trash,
  Warning,
  type IconComponent,
} from "@/components/icons";
import { StatusDot, statusLabel } from "@/components/status-dot";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { PROJECT_TABS, useProject } from "./project-context";
import { ProjectTabsNav } from "./project-tabs-nav";
import { projectHref, runningText } from "./shared";
import { PROJECT_ACTION_LABEL, useProjectActions, type ProjectAction } from "./use-project-actions";

const ACTION_ICON: Record<ProjectAction, IconComponent> = {
  start: Start,
  stop: Stop,
  restart: Restart,
  redeploy: Layers,
};

const BUTTON_H = "h-8 max-md:h-11";

/** Active tab id for `/projects/<slug-or-id>/<tab>` (works for id URLs from old links too). */
function activeTabId(pathname: string): string {
  const segment = pathname.split("/").filter(Boolean)[2] ?? "";
  return PROJECT_TABS.find((t) => t.href === (segment ? `/${segment}` : ""))?.id ?? "overview";
}

/**
 * Dokploy service header: icon, name, status line, actions (Start / Stop / Restart / Redeploy /
 * More), then the tab bar. Also sets the top bar breadcrumbs and registers the right-click items.
 */
export function ProjectHeader() {
  const { detail, stale, refresh } = useProject();
  const { project, group } = detail;
  const pathname = usePathname();
  const router = useRouter();
  const base = projectHref(project.slug);
  const tabId = activeTabId(pathname);
  const tab = PROJECT_TABS.find((t) => t.id === tabId);
  const { pending, reasons, runProject } = useProjectActions();
  const busy = pending.project !== undefined;
  const headerRef = useRef<HTMLElement>(null);
  const [retrying, setRetrying] = useState(false);

  // Old links open /projects/<id>/…: swap in the canonical slug so tab links and the URL agree.
  useEffect(() => {
    const parts = pathname.split("/");
    if (!parts[2]) return;
    let segment = parts[2];
    try {
      segment = decodeURIComponent(segment);
    } catch {
      /* keep raw */
    }
    if (segment === project.slug) return;
    parts[2] = encodeURIComponent(project.slug);
    router.replace(`${parts.join("/")}${window.location.search}${window.location.hash}`);
  }, [pathname, project.slug, router]);

  useBreadcrumbs([
    { title: "Projects", href: "/projects" },
    { title: project.name, href: base },
    ...(tab && tab.id !== "overview" ? [{ title: tab.title, href: `${base}${tab.href}` }] : []),
  ]);

  async function copyId() {
    if (await copyText(project.id)) toast.success("Copied project ID");
    else toast.error("Couldn't copy the project ID. Select it in Advanced and copy it manually.");
  }

  useContextMenuItems(
    headerRef,
    () => [
      ...(["start", "stop", "restart", "redeploy"] as const).map((action) => ({
        label: PROJECT_ACTION_LABEL[action],
        icon: ACTION_ICON[action],
        disabled: busy || reasons[action] !== null,
        hint: !busy && reasons[action] ? reasons[action]! : undefined,
        onSelect: () => void runProject(action),
      })),
      { type: "separator" as const },
      { label: "Copy project ID", icon: Copy, onSelect: () => void copyId() },
      { label: "Open logs", icon: Logs, onSelect: () => router.push(projectHref(project.slug, "logs")) },
    ],
    { label: project.name },
  );

  const total = group?.total ?? 0;
  const running = group?.runningCount ?? 0;
  const status = group?.status ?? "empty";
  const stackCount = detail.stacks.length;
  const iconGroup = group ?? { name: project.name, icon: project.icon, containers: [] };

  async function retry() {
    setRetrying(true);
    await refresh();
    setRetrying(false);
  }

  return (
    <>
      <header ref={headerRef} className="border-b border-border px-4 pt-5 md:px-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            <AppIcon group={iconGroup} size="md" dimmed={status === "stopped"} warning={status === "degraded"} />
            <div className="min-w-0 space-y-1">
              <h1 className="truncate text-xl font-semibold tracking-tight" title={project.name}>
                {project.name}
              </h1>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <span className="inline-flex items-center gap-1.5" data-testid="project-header-status">
                  <StatusDot status={status} label={statusLabel(status)} className="size-2" />
                  <span className="tabular-nums">{runningText(running, total)}</span>
                </span>
                <span className="tabular-nums">
                  {stackCount === 0 ? "No stacks yet" : stackCount === 1 ? "1 stack" : `${stackCount} stacks`}
                </span>
              </p>
              {project.description ? (
                <p className="line-clamp-2 max-w-2xl text-sm text-muted-foreground">{project.description}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(["start", "stop", "restart"] as const).map((action) => {
              const Icon = ACTION_ICON[action];
              const reason = reasons[action];
              return (
                <ActionTooltip key={action} reason={busy ? null : reason}>
                  {(describedBy) => (
                    <Button
                      variant="outline"
                      className={cn(BUTTON_H, "gap-1.5 px-3 active:scale-[0.97]")}
                      aria-describedby={describedBy}
                      disabled={busy || reason !== null}
                      onClick={() => void runProject(action)}
                      data-testid={`project-header-action-${action}`}
                    >
                      {pending.project === action ? <Spinner /> : <Icon size={14} aria-hidden />}
                      {PROJECT_ACTION_LABEL[action]}
                    </Button>
                  )}
                </ActionTooltip>
              );
            })}
            <ActionTooltip reason={busy ? null : reasons.redeploy}>
              {(describedBy) => (
                <Button
                  className={cn(BUTTON_H, "gap-1.5 px-3 active:scale-[0.97]")}
                  aria-describedby={describedBy}
                  disabled={busy || reasons.redeploy !== null}
                  onClick={() => void runProject("redeploy")}
                  data-testid="project-header-action-redeploy"
                >
                  {pending.project === "redeploy" ? <Spinner /> : <Layers size={14} aria-hidden />}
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
                  aria-label={`More actions for ${project.name}`}
                  data-testid="project-header-action-more"
                >
                  <More size={16} aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onSelect={() => void copyId()}>
                  <Copy size={16} aria-hidden />
                  Copy project ID
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href={projectHref(project.slug, "logs")}>
                    <Logs size={16} aria-hidden />
                    Open logs
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href={projectHref(project.slug, "deployments")}>
                    <Layers size={16} aria-hidden />
                    Deployments
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild variant="destructive">
                  <Link href={`${projectHref(project.slug, "advanced")}#danger-zone`}>
                    <Trash size={16} aria-hidden />
                    Delete project
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <ProjectTabsNav slug={project.slug} activeId={tabId} className="mt-4" />
      </header>

      {stale ? (
        <div
          role="status"
          data-testid="project-stale"
          className="mx-4 mt-4 flex items-center gap-2.5 rounded-lg border border-border bg-card py-1.5 pr-1.5 pl-3 text-sm text-muted-foreground md:mx-6"
        >
          <Warning size={16} aria-hidden className="shrink-0 text-status-warning" />
          <span className="min-w-0 flex-1">
            Couldn&apos;t refresh this project. Showing the last known state.
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 shrink-0 gap-1.5 max-md:h-11"
            disabled={retrying}
            onClick={() => void retry()}
          >
            {retrying ? <Spinner /> : null}
            Retry
          </Button>
        </div>
      ) : null}

      {!detail.docker.reachable ? (
        <div
          role="status"
          className="mx-4 mt-4 flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-sm text-muted-foreground md:mx-6"
        >
          <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-status-error" />
          <span className="min-w-0">
            {detail.docker.message ?? "Docker isn't reachable right now."} Container state may be out of date.
          </span>
        </div>
      ) : null}
    </>
  );
}
