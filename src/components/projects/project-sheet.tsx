"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  BookmarkPlus,
  Cpu,
  FileText,
  Loader2,
  MemoryStick,
  Play,
  RotateCw,
  Square,
  Trash2,
} from "lucide-react";
import { LogoIcon } from "@/components/logo";
import { StatusWindow } from "@/components/status-window";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ContainerSummary, ProjectGroup } from "@/lib/docker/types";
import { LOGO_PRESETS, LOGO_PRESET_LABELS } from "@/lib/constants";
import { formatBytes, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EnvEditor } from "./env-editor";
import { LogsViewer } from "./logs-viewer";
import { containerStatus } from "./projects-view";

type Tab = "containers" | "logs" | "environment";

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const error =
        data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error
          : `Request failed (${res.status}).`;
      return { ok: false, error };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, error: "Couldn't reach Home. Check your connection and try again." };
  }
}

const ACTION_ICON = {
  start: Play,
  stop: Square,
  restart: RotateCw,
} as const;

const ACTION_DONE: Record<"start" | "stop" | "restart", string> = {
  start: "Started",
  stop: "Stopped",
  restart: "Restarted",
};

const ACTION_LABEL: Record<"start" | "stop" | "restart", string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
};

export function ProjectSheet({
  group,
  allContainers,
  open,
  onClose,
  onChanged,
  onSaveAuto,
}: {
  group: ProjectGroup | null;
  allContainers: ContainerSummary[];
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onSaveAuto?: () => void;
}) {
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent
        side="right"
        data-testid="project-detail-sheet"
        className="flex w-full! flex-col gap-0 p-0 sm:max-w-[560px]"
      >
        {group ? (
          // key remounts per group so tab/log/pending state resets naturally
          <SheetBody
            key={group.key}
            group={group}
            allContainers={allContainers}
            onChanged={onChanged}
            onClose={onClose}
            onSaveAuto={onSaveAuto}
          />
        ) : (
          <SheetHeader className="border-b border-border px-5 pt-5 pb-4">
            <SheetTitle className="text-base text-muted-foreground">
              This project isn&apos;t available.
            </SheetTitle>
          </SheetHeader>
        )}
      </SheetContent>
    </Sheet>
  );
}

function SheetBody({
  group: g,
  allContainers,
  onChanged,
  onClose,
  onSaveAuto,
}: {
  group: ProjectGroup;
  allContainers: ContainerSummary[];
  onChanged: () => void;
  onClose: () => void;
  onSaveAuto?: () => void;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("containers");
  const [logContainer, setLogContainer] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  const effectiveLogContainer = useMemo(() => {
    if (logContainer && g.containers.some((c) => c.id === logContainer)) return logContainer;
    return g.containers[0]?.id ?? null;
  }, [g, logContainer]);

  const projectId = g.projectId;
  const isFolder = g.kind === "folder";

  async function runAction(action: "start" | "stop" | "restart", ids: string[]) {
    const tag = `${action}:${ids.join(",")}`;
    setPending(tag);
    const out = await api<{ results: { ok: boolean; error?: string }[] }>(
      "/api/containers/actions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids }),
      },
    );
    setPending(null);
    if (!out.ok) {
      toast.error(out.error);
      return;
    }
    const failed = out.data.results.filter((r) => !r.ok).length;
    const label = ACTION_DONE[action];
    if (failed === 0) toast.success(`${label} ${g.name}`);
    else toast.warning(`${label} ${g.name}, ${failed} failed`);
    onChanged();
  }

  function groupIds() {
    return g.containers.map((c) => c.id);
  }

  return (
    <>
      <SheetHeader className="border-b border-border px-5 pt-5 pb-4">
          <div className="flex items-start gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-[12px] border border-border bg-background text-primary">
              {g.icon ? (
                <span className="size-6">
                  <LogoIcon preset={g.icon} />
                </span>
              ) : (
                <span className="text-sm text-muted-foreground">
                  {g.name.slice(0, 1).toUpperCase()}
                </span>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <SheetTitle className="flex items-center gap-2 pr-8 text-lg">
                <span className="truncate">{g.name}</span>
                <Badge variant="secondary" className="shrink-0">
                  {kindLabel(g.kind)}
                </Badge>
              </SheetTitle>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <StatusWindow status={g.status} size="sm" />
                  <span className="tabular-nums">
                    {g.runningCount} of {g.total} running
                  </span>
                </span>
                <span className="flex items-center gap-1 tabular-nums">
                  <Cpu className="size-3" aria-hidden />
                  {formatPercent(g.cpuPercent, 0)} CPU
                </span>
                <span className="flex items-center gap-1 tabular-nums">
                  <MemoryStick className="size-3" aria-hidden />
                  {formatBytes(g.memBytes)}
                </span>
              </div>
              {g.composePath ? (
                <p className="mt-1 truncate text-[11px] text-muted-foreground/80" title={g.composePath}>
                  {g.composePath}
                </p>
              ) : null}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {(["start", "stop", "restart"] as const).map((action) => {
              const Icon = ACTION_ICON[action];
              const ids = groupIds();
              const disabled =
                ids.length === 0 ||
                (action === "start" && g.containers.every((c) => c.state === "running")) ||
                (action === "stop" &&
                  g.containers.every(
                    (c) => c.state === "exited" || c.state === "created" || c.state === "dead",
                  ));
              const isPending = pending !== null;
              return (
                <Button
                  key={action}
                  variant="outline"
                  size="sm"
                  className="h-9 gap-1.5 px-2.5 text-xs"
                  disabled={disabled || isPending}
                  onClick={() => void runAction(action, ids)}
                >
                  {pending === `${action}:${ids.join(",")}` ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Icon className="size-3.5" aria-hidden />
                  )}
                  {ACTION_LABEL[action]}
                </Button>
              );
            })}
            {g.kind === "auto" && onSaveAuto ? (
              <Button
                variant="secondary"
                size="sm"
                className="h-9 gap-1.5 px-2.5 text-xs"
                onClick={() => {
                  onSaveAuto();
                  onClose();
                }}
              >
                <BookmarkPlus className="size-3.5" aria-hidden />
                Save as project
              </Button>
            ) : null}
          </div>
        </SheetHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="mx-5 mt-3 w-fit">
            <TabsTrigger value="containers" className="px-3">
              Containers
            </TabsTrigger>
            <TabsTrigger value="logs" className="px-3">
              Logs
            </TabsTrigger>
            <TabsTrigger value="environment" className="px-3">
              Environment
            </TabsTrigger>
          </TabsList>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-5">
            <TabsContent value="containers" className="mt-0 min-h-0 flex-1 space-y-4 overflow-y-auto py-4">
              {g.containers.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                  No containers in this group yet.
                </p>
              ) : (
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {g.containers.map((c) => (
                    <ContainerRow
                      key={c.id}
                      container={c}
                      pending={pending}
                      onAction={(a) => void runAction(a, [c.id])}
                      onLogs={() => {
                        setLogContainer(c.id);
                        setTab("logs");
                      }}
                    />
                  ))}
                </ul>
              )}

              {isFolder && projectId ? (
                <FolderContainers
                  key={g.containers.map((c) => c.name).sort().join(",")}
                  projectId={projectId}
                  assigned={new Set(g.containers.map((c) => c.name))}
                  all={allContainers}
                  onSaved={onChanged}
                />
              ) : null}

              {projectId ? (
                <ProjectSettings
                  group={g}
                  onSaved={onChanged}
                  onDeleted={() => {
                    onChanged();
                    onClose();
                    router.refresh();
                  }}
                />
              ) : null}
            </TabsContent>

            <TabsContent value="logs" className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden py-4">
              {effectiveLogContainer ? (
                <LogsPanel
                  containers={g.containers}
                  selected={effectiveLogContainer}
                  onSelect={setLogContainer}
                />
              ) : (
                <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                  This group has no containers to show logs for.
                </p>
              )}
            </TabsContent>

            <TabsContent value="environment" className="mt-0 min-h-0 flex-1 overflow-y-auto py-4">
              {projectId && g.kind === "compose" && g.composePath ? (
                <EnvEditor projectId={projectId} />
              ) : (
                <div className="rounded-lg border border-dashed border-border p-4">
                  <p className="text-sm text-muted-foreground">
                    {projectId
                      ? "Environment editing needs a compose file. This project doesn't have one yet."
                      : "Save this group as a project with a compose file to edit its environment."}
                  </p>
                </div>
              )}
            </TabsContent>
          </div>
        </Tabs>
    </>
  );
}

function kindLabel(kind: ProjectGroup["kind"]): string {
  switch (kind) {
    case "compose":
      return "Compose";
    case "folder":
      return "Folder";
    case "auto":
      return "Detected";
    default:
      return "Ungrouped";
  }
}

// ---------------------------------------------------------------------------

function ContainerRow({
  container: c,
  pending,
  onAction,
  onLogs,
}: {
  container: ContainerSummary;
  pending: string | null;
  onAction: (action: "start" | "stop" | "restart") => void;
  onLogs: () => void;
}) {
  const status = containerStatus(c);
  const canStart = c.state !== "running";
  const canStop = !(c.state === "exited" || c.state === "created" || c.state === "dead");
  return (
    <li className="flex items-center gap-2.5 px-3 py-2">
      <StatusWindow status={status} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-foreground" title={c.name}>
          {c.name}
        </p>
        <p className="truncate text-xs text-muted-foreground" title={c.image}>
          {c.image}
        </p>
      </div>
      <span className="shrink-0 text-xs text-muted-foreground">{c.state}</span>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={`Start ${c.name}`}
          disabled={!canStart || pending !== null}
          onClick={() => onAction("start")}
        >
          <Play className="size-3.5" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={`Stop ${c.name}`}
          disabled={!canStop || pending !== null}
          onClick={() => onAction("stop")}
        >
          <Square className="size-3.5" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={`Restart ${c.name}`}
          disabled={pending !== null}
          onClick={() => onAction("restart")}
        >
          <RotateCw className="size-3.5" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1 px-2 text-xs"
          onClick={onLogs}
        >
          <FileText className="size-3.5" aria-hidden />
          Logs
        </Button>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------

function FolderContainers({
  projectId,
  assigned,
  all,
  onSaved,
}: {
  projectId: string;
  assigned: ReadonlySet<string>;
  all: ContainerSummary[];
  onSaved: () => void;
}) {
  const [checked, setChecked] = useState<Set<string>>(new Set(assigned));
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const out = await api<{ ok: boolean }>(`/api/projects/${projectId}/containers`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ containerNames: [...checked] }),
    });
    setSaving(false);
    if (out.ok) {
      toast.success("Containers updated");
      onSaved();
    } else {
      toast.error(out.error);
    }
  }

  const sorted = [...all].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section className="rounded-xl border border-border bg-card/50 p-4">
      <h3 className="text-sm font-medium text-foreground">Folder containers</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Choose which containers belong to this folder.
      </p>
      <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto">
        {sorted.map((c) => (
          <li key={c.id}>
            <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-sm hover:bg-muted/40">
              <Checkbox
                checked={checked.has(c.name)}
                onCheckedChange={(v) => {
                  setChecked((prev) => {
                    const next = new Set(prev);
                    if (v === true) next.add(c.name);
                    else next.delete(c.name);
                    return next;
                  });
                }}
              />
              <span className="min-w-0 flex-1 truncate text-foreground">{c.name}</span>
              <span className="text-xs text-muted-foreground">{c.state}</span>
            </label>
          </li>
        ))}
      </ul>
      <Button size="sm" className="mt-3 h-9" onClick={() => void save()} disabled={saving}>
        {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
        Save
      </Button>
    </section>
  );
}

// ---------------------------------------------------------------------------

function ProjectSettings({
  group: g,
  onSaved,
  onDeleted,
}: {
  group: ProjectGroup;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(g.name);
  const [icon, setIcon] = useState<string | null>(g.icon);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function save() {
    if (!g.projectId) return;
    setSaving(true);
    const out = await api<{ project: { name: string } }>(`/api/projects/${g.projectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), icon }),
    });
    setSaving(false);
    if (out.ok) {
      toast.success("Project saved");
      onSaved();
    } else {
      toast.error(out.error);
    }
  }

  async function remove() {
    if (!g.projectId) return;
    setDeleting(true);
    const out = await api<{ ok: boolean }>(`/api/projects/${g.projectId}`, { method: "DELETE" });
    setDeleting(false);
    setDeleteOpen(false);
    if (out.ok) {
      toast.success(`Deleted ${g.name}`);
      onDeleted();
    } else {
      toast.error(out.error);
    }
  }

  return (
    <section className="rounded-xl border border-border bg-card/50 p-4">
      <h3 className="text-sm font-medium text-foreground">Project settings</h3>
      <div className="mt-3 space-y-3">
        <div className="space-y-1.5">
          <label htmlFor="project-rename" className="text-xs text-muted-foreground">
            Name
          </label>
          <Input
            id="project-rename"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            className="h-9"
          />
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-xs text-muted-foreground">Icon</legend>
          <div className="flex flex-wrap gap-1">
            {LOGO_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                title={LOGO_PRESET_LABELS[preset]}
                aria-pressed={icon === preset}
                onClick={() => setIcon(icon === preset ? null : preset)}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md border transition-colors",
                  icon === preset
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                <LogoIcon preset={preset} />
              </button>
            ))}
          </div>
        </fieldset>
        <div className="flex items-center gap-2">
          <Button size="sm" className="h-9" onClick={() => void save()} disabled={saving || !name.trim()}>
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Save
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto h-9 gap-1.5 text-status-error hover:text-status-error"
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 className="size-3.5" aria-hidden />
            Delete
          </Button>
        </div>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete project?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the project from Home. Containers keep running.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
            >
              {deleting ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

// ---------------------------------------------------------------------------

function LogsPanel({
  containers,
  selected,
  onSelect,
}: {
  containers: ContainerSummary[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const [tail, setTail] = useState<200 | 500 | 1000>(200);
  const [follow, setFollow] = useState(true);
  const container = containers.find((c) => c.id === selected);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <select
          value={selected}
          onChange={(e) => onSelect(e.target.value)}
          aria-label="Container"
          className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
        >
          {containers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <div className="flex rounded-lg border border-border bg-card p-0.5" role="group" aria-label="Log tail">
          {([200, 500, 1000] as const).map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={tail === n}
              onClick={() => setTail(n)}
              className={cn(
                "min-h-8 rounded-md px-2.5 text-xs tabular-nums transition-colors",
                tail === n ? "bg-primary/10 font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {n}
            </button>
          ))}
        </div>
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={follow}
            onChange={(e) => setFollow(e.target.checked)}
            className="size-4 accent-[var(--primary)]"
          />
          Follow
        </label>
      </div>
      {container ? (
        <div className="min-h-0 flex-1">
          <LogsViewer key={`${container.id}:${tail}`} containerId={container.id} tail={tail} follow={follow} />
        </div>
      ) : null}
    </div>
  );
}
