"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AppIcon } from "@/components/app-icon";
import {
  Cpu,
  Environment,
  Memory,
  More,
  Plus,
  Settings,
  Trash,
  Warning,
} from "@/components/icons";
import { StatusDot, statusLabel } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ContainerSummary, ProjectGroup } from "@/lib/docker/types";
import { formatBytes, formatPercent } from "@/lib/format";
import { ContainersTable, FolderContainers } from "./containers-table";
import { EnvEditor } from "./env-editor";
import { LogsPanel } from "./logs-viewer";
import { ActionTooltip, CopyButton, EmptyState, Spinner } from "./parts";
import { DeleteProjectDialog, ProjectSettings } from "./project-settings";
import {
  ACTION_ICON,
  ACTION_LABEL,
  CONTAINER_ACTIONS,
  disabledReason,
  kindLabel,
  runContainerAction,
  type ContainerAction,
  type DetailTab,
  type DirtySource,
} from "./shared";

export interface ProjectSheetProps {
  group: ProjectGroup | null;
  /** True until the first overview arrives (deep links open the sheet before data exists). */
  loading: boolean;
  /** First overview failed to load (deep link with no data yet). */
  loadError?: string | null;
  retrying?: boolean;
  onRetry?: () => void;
  allContainers: ContainerSummary[];
  open: boolean;
  tab: DetailTab;
  /** `?container=` (id or name) preselecting the log container. */
  logContainer: string | null;
  /** Guarded by the parent: may ask to discard unsaved changes first. */
  onTabChange: (tab: DetailTab) => void;
  onLogContainerChange: (id: string) => void;
  /** Switch to the Logs tab for one container. */
  onShowLogs: (containerId: string) => void;
  /** `force` skips the unsaved-changes prompt (e.g. after deleting the project). */
  onClose: (opts?: { force?: boolean }) => void;
  onChanged: () => void;
  /** A form in the sheet gained/lost unsaved edits. */
  onDirtyChange: (source: DirtySource, dirty: boolean) => void;
  /** "Save as project" request in flight for this group. */
  savingAuto?: boolean;
  onSaveAuto?: () => void;
}

export function ProjectSheet({
  group,
  loading,
  loadError,
  retrying = false,
  onRetry,
  open,
  onClose,
  ...rest
}: ProjectSheetProps) {
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent
        side="right"
        data-testid="project-detail-sheet"
        // Focus the panel itself on open: auto-focusing the first control (the copy button)
        // would pop its tooltip open on every mouse-opened sheet.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
        className="flex w-full! flex-col gap-0 p-0 sm:max-w-2xl! pb-[env(safe-area-inset-bottom)]"
      >
        {group ? (
          // key remounts per group so form/pending state resets naturally
          <SheetBody key={group.key} group={group} onClose={onClose} {...rest} />
        ) : loading ? (
          <div className="space-y-4 p-5" aria-busy="true">
            <SheetTitle className="sr-only">Loading project</SheetTitle>
            <SheetDescription className="sr-only">Fetching the latest container state.</SheetDescription>
            <div className="flex items-center gap-3">
              <Skeleton className="size-12 rounded-[22%]" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-3.5 w-28" />
              </div>
            </div>
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-48 w-full rounded-lg" />
          </div>
        ) : loadError ? (
          <div className="flex flex-1 flex-col p-5 pr-12">
            <SheetTitle className="text-base">Couldn&apos;t load this project</SheetTitle>
            <SheetDescription className="mt-1">{loadError}</SheetDescription>
            <EmptyState
              icon={Warning}
              tone="error"
              title="Projects didn't load"
              description="Check that Home is reachable, then try again."
              className="mt-6"
              action={
                onRetry ? (
                  <Button
                    variant="outline"
                    className="h-8 gap-1.5 max-md:h-11"
                    disabled={retrying}
                    onClick={onRetry}
                  >
                    {retrying ? <Spinner /> : null}
                    Try again
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div className="flex flex-1 flex-col p-5 pr-12">
            <SheetTitle className="text-base">Project not found</SheetTitle>
            <SheetDescription className="mt-1">
              It may have been deleted, or its containers are gone.
            </SheetDescription>
            <EmptyState
              icon={Warning}
              title="This project isn't available"
              description="Close this panel and pick a project from the list."
              className="mt-6"
              action={
                <Button variant="outline" className="h-8 max-md:h-11" onClick={() => onClose()}>
                  Back to projects
                </Button>
              }
            />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------

function SheetBody({
  group: g,
  allContainers,
  tab,
  logContainer,
  onTabChange,
  onLogContainerChange,
  onShowLogs,
  onChanged,
  onClose,
  onDirtyChange,
  savingAuto = false,
  onSaveAuto,
}: Omit<ProjectSheetProps, "group" | "loading" | "loadError" | "retrying" | "onRetry" | "open"> & {
  group: ProjectGroup;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const projectId = g.projectId;
  const isFolder = g.kind === "folder";
  const hasEnv = !!projectId && g.kind === "compose" && !!g.composePath;
  const activeTab: DetailTab = tab === "settings" && !projectId ? "containers" : tab;

  const effectiveLogContainer =
    g.containers.find((c) => c.id === logContainer || c.name === logContainer)?.id ??
    g.containers[0]?.id ??
    null;

  const groupTag = (action: ContainerAction) => `${action}:group`;

  async function run(
    action: ContainerAction,
    containers: readonly ContainerSummary[],
    tag: string,
    subject: string,
  ) {
    setPending(tag);
    const ok = await runContainerAction(action, containers, subject);
    setPending(null);
    if (ok) onChanged();
  }

  function onDeleted() {
    onChanged();
    // The project is gone: nothing left to save, so skip the unsaved-changes prompt.
    onClose({ force: true });
    router.refresh();
  }

  return (
    <>
      <div className="shrink-0 border-b border-border px-5 pt-5 pb-4">
        <div className="flex min-w-0 items-start gap-3 pr-8">
          <AppIcon group={g} size="md" dimmed={g.status === "stopped"} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <SheetTitle className="truncate text-lg font-semibold tracking-tight" title={g.name}>
                {g.name}
              </SheetTitle>
              <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                {kindLabel(g.kind)}
              </Badge>
            </div>
            <SheetDescription asChild>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot status={g.status} label={statusLabel(g.status)} className="size-2" />
                  <span className="tabular-nums">
                    {g.runningCount} of {g.total} running
                  </span>
                </span>
                <span className="inline-flex items-center gap-1 tabular-nums" title="CPU">
                  <Cpu size={12} aria-hidden />
                  <span className="sr-only">CPU </span>
                  {formatPercent(g.cpuPercent, 0)}
                </span>
                <span className="inline-flex items-center gap-1 tabular-nums" title="Memory">
                  <Memory size={12} aria-hidden />
                  <span className="sr-only">Memory </span>
                  {formatBytes(g.memBytes)}
                </span>
              </div>
            </SheetDescription>
            {g.composePath ? (
              <div className="mt-1.5 flex min-w-0 items-center gap-1">
                <code
                  className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                  title={g.composePath}
                >
                  {g.composePath}
                </code>
                <CopyButton value={g.composePath} label="Copy compose path" />
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {CONTAINER_ACTIONS.map((action) => {
            const Icon = ACTION_ICON[action];
            const reason = disabledReason(action, g.containers);
            return (
              <ActionTooltip key={action} reason={pending !== null ? null : reason}>
                {(describedBy) => (
                  <Button
                    variant="outline"
                    className="h-8 gap-1.5 px-3 active:scale-[0.97] max-md:h-11"
                    aria-describedby={describedBy}
                    disabled={pending !== null || reason !== null}
                    onClick={() => void run(action, g.containers, groupTag(action), g.name)}
                  >
                    {pending === groupTag(action) ? <Spinner /> : <Icon size={14} aria-hidden />}
                    {ACTION_LABEL[action]}
                  </Button>
                )}
              </ActionTooltip>
            );
          })}
          {g.kind === "auto" && onSaveAuto ? (
            <Button
              variant="secondary"
              className="h-8 gap-1.5 px-3 active:scale-[0.97] max-md:h-11"
              disabled={savingAuto}
              onClick={onSaveAuto}
            >
              {savingAuto ? <Spinner /> : <Plus size={14} aria-hidden />}
              Save as project
            </Button>
          ) : null}
          {projectId ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="ml-auto size-8 max-md:size-11"
                  aria-label={`More actions for ${g.name}`}
                >
                  <More size={16} aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {hasEnv ? (
                  <DropdownMenuItem onSelect={() => onTabChange("environment")}>
                    <Environment size={16} aria-hidden />
                    Environment
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => onTabChange("settings")}>
                  <Settings size={16} aria-hidden />
                  Settings
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
                  <Trash size={16} aria-hidden />
                  Delete project
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(v) => onTabChange(v as DetailTab)}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="shrink-0 px-5 pt-4">
          <TabsList className="w-full sm:w-fit max-md:h-11!">
            <TabsTrigger value="containers" className="px-3">
              Containers
            </TabsTrigger>
            <TabsTrigger value="logs" className="px-3">
              Logs
            </TabsTrigger>
            <TabsTrigger value="environment" className="px-3">
              Environment
            </TabsTrigger>
            {projectId ? (
              <TabsTrigger value="settings" className="px-3">
                Settings
              </TabsTrigger>
            ) : null}
          </TabsList>
        </div>

        <TabsContent
          value="containers"
          className="mt-0 min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4"
        >
          <ContainersTable
            containers={g.containers}
            pending={pending}
            onAction={(action, c) => void run(action, [c], `${action}:${c.id}`, c.name)}
            onLogs={(c) => onShowLogs(c.id)}
            emptyHint={
              isFolder
                ? "Pick containers for this folder below."
                : g.kind === "compose"
                  ? "Nothing from this compose project is running or created yet. Run docker compose up -d."
                  : "Containers show up here once they exist."
            }
          />
          {isFolder && projectId ? (
            <FolderContainers
              key={g.containers
                .map((c) => c.name)
                .sort()
                .join(",")}
              projectId={projectId}
              projectName={g.name}
              assigned={new Set(g.containers.map((c) => c.name))}
              all={allContainers}
              onSaved={onChanged}
              onDirtyChange={(d) => onDirtyChange("containers", d)}
            />
          ) : null}
        </TabsContent>

        <TabsContent
          value="logs"
          className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden px-5 py-4"
        >
          {effectiveLogContainer ? (
            <LogsPanel
              containers={g.containers}
              selected={effectiveLogContainer}
              onSelect={onLogContainerChange}
            />
          ) : (
            <EmptyState
              icon={Warning}
              title="No logs to show"
              description="This group has no containers yet."
            />
          )}
        </TabsContent>

        <TabsContent value="environment" className="mt-0 min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {hasEnv && projectId ? (
            <EnvEditor
              projectId={projectId}
              onDirtyChange={(d) => onDirtyChange("environment", d)}
            />
          ) : (
            <EmptyState
              icon={Environment}
              title="No environment file"
              description={
                projectId
                  ? "Environment editing needs a compose file. Import this project from its compose file to edit its .env."
                  : "Save this group as a project with a compose file to edit its environment."
              }
              action={
                g.kind === "auto" && onSaveAuto ? (
                  <Button
                    className="h-8 gap-1.5 max-md:h-11"
                    disabled={savingAuto}
                    onClick={onSaveAuto}
                  >
                    {savingAuto ? <Spinner /> : <Plus size={14} aria-hidden />}
                    Save as project
                  </Button>
                ) : undefined
              }
            />
          )}
        </TabsContent>

        {projectId ? (
          <TabsContent value="settings" className="mt-0 min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <ProjectSettings
              group={g}
              onSaved={onChanged}
              onDeleted={onDeleted}
              onDirtyChange={(d) => onDirtyChange("settings", d)}
            />
          </TabsContent>
        ) : null}
      </Tabs>

      {projectId ? (
        <DeleteProjectDialog
          group={g}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          onDeleted={onDeleted}
        />
      ) : null}
    </>
  );
}
