"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Clock, Edit, More, Plus, Start, Trash } from "@/components/icons";
import { useProject } from "@/components/project/project-context";
import { EmptyState, Spinner } from "@/components/projects/parts";
import { writeSearchParams } from "@/components/projects/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { describeCron } from "@/components/ui/cron-input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import {
  SCHEDULE_KIND_LABEL,
  SUPPORTED_SCHEDULE_KINDS,
  type ScheduleRunView,
  type ScheduleView,
  type SupportedScheduleKind,
} from "@/lib/schedules/types";
import { ScheduleDialog } from "./schedules-dialog";
import { RunStatus, ScheduleRuns } from "./schedules-runs";
import { ErrorPanel, TabBody, TabSkeleton, formatAbsolute, formatRelative, toastApiError, useApiGet, useNow } from "./tab-shared";

const LIST_POLL_MS = 5_000;
const IDLE_POLL_MS = 30_000;

/** One-line summary of a kind's config shown under the schedule name. */
function configSummary(s: ScheduleView): string | null {
  const c = s.config;
  if (!c) return null;
  if ("volumes" in c) {
    const parts: string[] = [c.volumes === "all" ? "All volumes" : `${c.volumes.length} ${c.volumes.length === 1 ? "volume" : "volumes"}`];
    if (c.includeFiles) parts.push("files");
    if (c.stopContainers) parts.push("stops containers");
    if (c.keepLastN) parts.push(`keeps last ${c.keepLastN}`);
    return parts.join(", ");
  }
  if ("command" in c) return `${c.command.length > 40 ? `${c.command.slice(0, 40)}…` : c.command} in ${c.containerName}`;
  if ("categories" in c) return `${c.categories.length} ${c.categories.length === 1 ? "category" : "categories"}`;
  return null;
}

export function SchedulesTab() {
  const { detail } = useProject();
  const { project } = detail;
  const stacks = detail.stacks.map((s) => ({ id: s.id, name: s.name }));
  const containers = (detail.group?.containers ?? []).map((c) => ({ name: c.name, state: c.state }));
  const searchParams = useSearchParams();
  const { data, error, reload } = useApiGet<{ schedules: ScheduleView[] }>(
    `/api/projects/${encodeURIComponent(project.id)}/schedules`,
  );
  const [overrides, setOverrides] = useState<Record<string, Partial<ScheduleView>>>({});
  const [dialog, setDialog] = useState<{ open: boolean; schedule: ScheduleView | null; kind?: SupportedScheduleKind }>({
    open: false,
    schedule: null,
  });
  const [confirmDelete, setConfirmDelete] = useState<ScheduleView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [runKeys, setRunKeys] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<Record<string, "run" | "toggle" | undefined>>({});
  const now = useNow(30_000);

  const schedules = (data?.schedules ?? []).map((s) => ({ ...s, ...overrides[s.id] }));
  const anyRunning = schedules.some((s) => s.running);

  useEffect(() => {
    const t = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, anyRunning ? LIST_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(t);
  }, [anyRunning, reload]);

  // Deep link ?new=<kind> (e.g. the Backups tab's "New schedule"): open the
  // create dialog with that kind preselected, then clear the param.
  const newKind = searchParams.get("new");
  const [handledNew, setHandledNew] = useState<string | null>(null);
  if (newKind && newKind !== handledNew) {
    setHandledNew(newKind);
    if ((SUPPORTED_SCHEDULE_KINDS as readonly string[]).includes(newKind)) {
      setDialog({ open: true, schedule: null, kind: newKind as SupportedScheduleKind });
    }
  }
  useEffect(() => {
    if (newKind) writeSearchParams((p) => p.delete("new"));
  }, [newKind]);

  async function refreshList() {
    await reload();
    setOverrides({});
  }

  /** Reload, then drop the optimistic override for one schedule (server state wins). */
  async function settle(id: string) {
    await reload();
    setOverrides((o) => {
      const next = { ...o };
      delete next[id];
      return next;
    });
  }

  function toggleExpanded(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function setEnabled(s: ScheduleView, enabled: boolean) {
    setBusy((b) => ({ ...b, [s.id]: "toggle" }));
    setOverrides((o) => ({ ...o, [s.id]: { ...o[s.id], enabled } }));
    const out = await apiFetch<{ schedule: ScheduleView }>(`/api/schedules/${encodeURIComponent(s.id)}`, {
      method: "PATCH",
      json: { enabled },
    });
    setBusy((b) => ({ ...b, [s.id]: undefined }));
    if (!out.ok) {
      setOverrides((o) => ({ ...o, [s.id]: { ...o[s.id], enabled: s.enabled } }));
      toastApiError(out, enabled ? `Couldn't turn on ${s.name}.` : `Couldn't pause ${s.name}.`);
      return;
    }
    setOverrides((o) => ({ ...o, [s.id]: out.data.schedule }));
    toast.success(enabled ? `${s.name} is on` : `${s.name} is paused`);
    void settle(s.id);
  }

  async function runNow(s: ScheduleView) {
    setBusy((b) => ({ ...b, [s.id]: "run" }));
    const out = await apiFetch<{ run: ScheduleRunView; schedule: ScheduleView }>(
      `/api/schedules/${encodeURIComponent(s.id)}/run`,
      { method: "POST" },
    );
    setBusy((b) => ({ ...b, [s.id]: undefined }));
    if (!out.ok) {
      toastApiError(out, `Couldn't run ${s.name}.`);
      return;
    }
    const { run } = out.data;
    if (run.status === "success") toast.success(`${s.name} finished`);
    else if (run.status === "failed") toast.error(`${s.name} failed`, { description: run.error ?? "Open the run history for details." });
    else toast.success(`${s.name} is running`, { description: "The run history updates when it finishes." });
    setExpanded((prev) => new Set(prev).add(s.id));
    setRunKeys((k) => ({ ...k, [s.id]: (k[s.id] ?? 0) + 1 }));
    setOverrides((o) => ({ ...o, [s.id]: { ...out.data.schedule, running: run.status === "running" } }));
    void settle(s.id);
  }

  async function remove() {
    if (!confirmDelete) return;
    setDeleting(true);
    const out = await apiFetch(`/api/schedules/${encodeURIComponent(confirmDelete.id)}`, { method: "DELETE" });
    setDeleting(false);
    if (!out.ok) {
      toastApiError(out, `Couldn't delete ${confirmDelete.name}.`);
      return;
    }
    toast.success(`Deleted ${confirmDelete.name}`);
    setConfirmDelete(null);
    void refreshList();
  }

  const openCreate = () => setDialog({ open: true, schedule: null, kind: undefined });

  if (error && !data) {
    return <ErrorPanel title="Couldn't load schedules" error={error} onRetry={() => void reload()} testId="schedules-error" />;
  }
  if (!data) return <TabSkeleton cards={1} label="Loading schedules" />;

  if (stacks.length === 0 && schedules.length === 0) {
    return (
      <EmptyState
        icon={Clock}
        title="Add a stack to schedule actions"
        description="Schedules restart, redeploy or update a stack at set times. This project has no stacks yet."
        action={
          <Button asChild size="sm" className="max-md:h-11">
            <Link href={`/projects/${project.slug}/containers`}>
              <Plus size={14} aria-hidden />
              Add a stack
            </Link>
          </Button>
        }
      />
    );
  }

  return (
    <TabBody>
      <Card size="sm">
        <CardHeader className="border-b">
          <CardTitle>Schedules</CardTitle>
          <CardDescription>Restart, redeploy, pull, back up, run a command or clean up on a timetable. Times use each schedule&apos;s time zone.</CardDescription>
          <CardAction>
            <Button size="sm" className="max-md:h-11" onClick={openCreate} disabled={stacks.length === 0} data-testid="schedule-create">
              <Plus size={14} aria-hidden />
              Create schedule
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {schedules.length === 0 ? (
            <EmptyState
              icon={Clock}
              title="No schedules yet"
              description="Create one to restart a stack every night or pull new images weekly."
              className="border-0 py-8"
              action={
                <Button size="sm" className="max-md:h-11" onClick={openCreate} data-testid="schedule-create-empty">
                  <Plus size={14} aria-hidden />
                  Create schedule
                </Button>
              }
            />
          ) : (
            <ul className="divide-y divide-border">
              {schedules.map((s) => {
                const isOpen = expanded.has(s.id);
                const summary = configSummary(s);
                return (
                  <li key={s.id} data-testid={`schedule-row-${s.id}`} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center">
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="mt-0.5 shrink-0 text-muted-foreground max-md:size-11"
                          aria-expanded={isOpen}
                          aria-controls={`schedule-runs-panel-${s.id}`}
                          aria-label={isOpen ? `Hide run history of ${s.name}` : `Show run history of ${s.name}`}
                          onClick={() => toggleExpanded(s.id)}
                          data-testid={`schedule-expand-${s.id}`}
                        >
                          {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                        </Button>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-medium">{s.name}</span>
                            <Badge variant="secondary" className="font-normal">
                              {SCHEDULE_KIND_LABEL[s.kind]}
                            </Badge>
                            {!s.enabled ? (
                              <Badge variant="outline" className="font-normal text-muted-foreground">
                                Paused
                              </Badge>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
                            <span>{describeCron(s.cron)}</span>
                            <span>{s.stackId ? (s.stackName ?? "Deleted stack") : "All stacks"}</span>
                            <span>{s.timezone ?? "Server time"}</span>
                            {summary ? <span className="max-w-72 truncate" title={summary}>{summary}</span> : null}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-x-6 gap-y-1 pl-10 text-sm md:w-80 md:shrink-0 md:pl-0">
                        <div className="min-w-0">
                          <p className="text-xs text-muted-foreground">Next run</p>
                          {s.enabled && s.nextRunAt ? (
                            <p className="truncate" title={formatAbsolute(s.nextRunAt, s.timezone)}>
                              <time dateTime={s.nextRunAt}>{formatRelative(s.nextRunAt, now)}</time>
                              <span className="block truncate text-xs text-muted-foreground">{formatAbsolute(s.nextRunAt, s.timezone)}</span>
                            </p>
                          ) : (
                            <p className="text-muted-foreground">{s.enabled ? "Not scheduled" : "Paused"}</p>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs text-muted-foreground">Last run</p>
                          <RunStatus status={s.running ? "running" : s.lastStatus} />
                          {s.lastRunAt && !s.running ? (
                            <span className="block truncate text-xs text-muted-foreground" title={formatAbsolute(s.lastRunAt)}>
                              {formatRelative(s.lastRunAt, now)}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 pl-10 md:pl-0">
                        <Switch
                          checked={s.enabled}
                          disabled={busy[s.id] === "toggle"}
                          onCheckedChange={(v) => void setEnabled(s, v)}
                          aria-label={s.enabled ? `Pause ${s.name}` : `Turn on ${s.name}`}
                          data-testid={`schedule-toggle-${s.id}`}
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          className="max-md:h-11"
                          disabled={busy[s.id] === "run" || s.running}
                          title={s.running ? "Already running" : undefined}
                          onClick={() => void runNow(s)}
                          data-testid={`schedule-run-${s.id}`}
                        >
                          {busy[s.id] === "run" || s.running ? <Spinner /> : <Start size={14} aria-hidden />}
                          Run now
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" className="max-md:size-11" aria-label={`More actions for ${s.name}`} data-testid={`schedule-more-${s.id}`}>
                              <More size={16} aria-hidden />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setDialog({ open: true, schedule: s })} data-testid={`schedule-edit-${s.id}`}>
                              <Edit size={14} aria-hidden />
                              Edit
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(s)} data-testid={`schedule-delete-${s.id}`}>
                              <Trash size={14} aria-hidden />
                              Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                    {isOpen ? (
                      <div id={`schedule-runs-panel-${s.id}`} className="mt-3 pl-10">
                        <ScheduleRuns scheduleId={s.id} refreshKey={runKeys[s.id] ?? 0} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <ScheduleDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        projectId={project.id}
        stacks={stacks}
        containers={containers}
        schedule={dialog.schedule}
        defaultKind={dialog.kind}
        onSaved={() => void refreshList()}
      />

      <AlertDialog open={confirmDelete !== null} onOpenChange={(open) => !open && !deleting && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirmDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The schedule and its run history are removed. Containers and deployments are not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
              data-testid="schedule-delete-confirm"
            >
              {deleting ? <Spinner /> : null}
              Delete schedule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TabBody>
  );
}
