"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  FolderPlus,
  FileUp,
  Loader2,
  Play,
  RotateCw,
  Search,
  Square,
} from "lucide-react";
import { LogoIcon } from "@/components/logo";
import { StatusWindow, type StatusWindowStatus } from "@/components/status-window";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { ProjectsOverview } from "@/lib/projects/service";
import type { ContainerSummary, ProjectGroup } from "@/lib/docker/types";
import { LOGO_PRESETS, LOGO_PRESET_LABELS, type LogoPreset } from "@/lib/constants";
import { formatBytes, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ProjectSheet } from "./project-sheet";
import { testIdFor } from "./testid";

type Filter = "all" | "compose" | "folders" | "unsorted";
type Outcome<T> = { ok: true; data: T } | { ok: false; error: string };

async function api<T>(url: string, init?: RequestInit): Promise<Outcome<T>> {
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

const ACTION_LABEL: Record<string, string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
};

const ACTION_DONE: Record<string, string> = {
  start: "Started",
  stop: "Stopped",
  restart: "Restarted",
};

export function containerStatus(c: ContainerSummary): StatusWindowStatus {
  if (c.state === "running") return c.health === "unhealthy" ? "degraded" : "running";
  if (c.state === "restarting" || c.state === "dead" || c.health === "unhealthy") return "degraded";
  return "stopped";
}

function kindBadge(kind: ProjectGroup["kind"]): string {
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

function matchesFilter(g: ProjectGroup, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "compose") return g.kind === "compose";
  if (filter === "folders") return g.kind === "folder";
  return g.kind === "auto" || g.kind === "ungrouped";
}

function groupActionState(g: ProjectGroup, action: "start" | "stop" | "restart") {
  const states = g.containers.map((c) => c.state);
  if (action === "start") return { disabled: states.every((s) => s === "running"), any: states.length > 0 };
  if (action === "stop")
    return {
      disabled: states.every((s) => s === "exited" || s === "created" || s === "dead"),
      any: states.length > 0,
    };
  return { disabled: states.length === 0, any: states.length > 0 };
}

// ---------------------------------------------------------------------------

export function ProjectsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const openKey = searchParams.get("open");

  const [overview, setOverview] = useState<ProjectsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null); // `${action}:${key}`

  const refresh = useCallback(async () => {
    const out = await api<ProjectsOverview>("/api/projects");
    if (out.ok) {
      setOverview(out.data);
      setLoadError(null);
    } else {
      setLoadError(out.error);
    }
  }, []);

  useEffect(() => {
    // refresh() is invoked via .then so setState never runs synchronously
    // inside the effect body (react-hooks/set-state-in-effect).
    void Promise.resolve().then(refresh);
    const t = window.setInterval(() => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    }, 5_000);
    const onVisible = () => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const groups = useMemo(() => overview?.groups ?? [], [overview]);
  const openGroup = useMemo(
    () => (openKey ? groups.find((g) => g.key === openKey) ?? null : null),
    [groups, openKey],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((g) => {
      if (!matchesFilter(g, filter)) return false;
      if (!q) return true;
      if (g.name.toLowerCase().includes(q)) return true;
      return g.containers.some((c) => c.name.toLowerCase().includes(q));
    });
  }, [groups, filter, query]);

  async function runGroupAction(action: "start" | "stop" | "restart", g: ProjectGroup) {
    const ids = g.containers.map((c) => c.id);
    if (ids.length === 0) return;
    const tag = `${action}:${g.key}`;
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
    if (failed === 0) toast.success(`${ACTION_DONE[action]} ${g.name}`);
    else toast.warning(`${ACTION_DONE[action]} ${g.name}, ${failed} failed`);
    void refresh();
  }

  async function saveAutoGroup(g: ProjectGroup) {
    const out = await api<{ project: { id: string } }>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "compose",
        name: g.name,
        composeProject: g.composeProject,
        ...(g.composePath ? { composePath: g.composePath } : {}),
      }),
    });
    if (out.ok) {
      toast.success(`Saved ${g.name} as a project`);
      void refresh();
    } else {
      toast.error(out.error);
    }
  }

  function openDetail(key: string) {
    router.push(`/projects?open=${encodeURIComponent(key)}`);
  }
  function closeDetail() {
    if (window.history.length > 1) router.back();
    else router.replace("/projects");
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">
            Projects
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Compose stacks and folders, grouped the way you like.
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button data-testid="add-project-button" className="h-11 md:h-9">
              Add project
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setImportOpen(true)}>
              <FileUp className="size-4" />
              Import compose file
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setFolderOpen(true)}>
              <FolderPlus className="size-4" />
              New folder
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {!overview?.docker.reachable && overview ? (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
          {overview.docker.message ?? "Docker isn't reachable right now."}
        </p>
      ) : null}
      {loadError && !overview ? (
        <p className="rounded-xl border border-status-error/40 bg-card px-4 py-3 text-sm text-status-error">
          {loadError}
        </p>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div
          role="group"
          aria-label="Filter projects"
          className="flex w-full rounded-lg border border-border bg-card p-0.5 sm:w-auto"
        >
          {(
            [
              ["all", "All"],
              ["compose", "Compose"],
              ["folders", "Folders"],
              ["unsorted", "Unsorted"],
            ] as [Filter, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                "min-h-9 flex-1 rounded-md px-3 text-sm transition-colors sm:flex-none",
                filter === value
                  ? "bg-primary/10 font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:max-w-xs sm:flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects or containers"
            className="h-10 pl-9 md:h-9"
            aria-label="Search projects"
          />
        </div>
      </div>

      {!overview ? (
        <div className="grid gap-4 md:grid-cols-2" aria-busy="true">
          <Skeleton className="h-44 rounded-xl" />
          <Skeleton className="h-44 rounded-xl" />
        </div>
      ) : visible.length === 0 ? (
        <section className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="text-sm font-medium text-foreground">
            {groups.length === 0 ? "No projects yet" : "Nothing matches"}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {groups.length === 0
              ? "Import a compose file or create a folder to get started."
              : "Try a different filter or search."}
          </p>
        </section>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visible.map((g) => (
            <ProjectCard
              key={g.key}
              group={g}
              pending={pending}
              onAction={(a) => void runGroupAction(a, g)}
              onDetails={() => openDetail(g.key)}
              onSaveAuto={() => void saveAutoGroup(g)}
            />
          ))}
        </div>
      )}

      <ImportComposeDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onDone={() => void refresh()}
      />
      <NewFolderDialog
        open={folderOpen}
        onOpenChange={setFolderOpen}
        onDone={() => void refresh()}
      />

      <ProjectSheet
        group={openGroup}
        allContainers={groups.flatMap((g) => g.containers)}
        open={openKey !== null}
        onClose={closeDetail}
        onChanged={() => void refresh()}
        onSaveAuto={openGroup?.kind === "auto" ? () => void saveAutoGroup(openGroup) : undefined}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

function ProjectCard({
  group: g,
  pending,
  onAction,
  onDetails,
  onSaveAuto,
}: {
  group: ProjectGroup;
  pending: string | null;
  onAction: (action: "start" | "stop" | "restart") => void;
  onDetails: () => void;
  onSaveAuto: () => void;
}) {
  const shown = g.containers.slice(0, 4);
  const more = g.containers.length - shown.length;
  return (
    <article
      data-testid={`project-card-${testIdFor(g.key)}`}
      className="flex min-w-0 flex-col rounded-xl border border-border bg-card"
    >
      <div className="flex items-start gap-3 p-4 pb-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[12px] border border-border bg-background text-primary">
          {g.icon ? (
            <span className="size-5">
              <LogoIcon preset={g.icon} />
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">{g.name.slice(0, 1).toUpperCase()}</span>
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-medium text-foreground" title={g.name}>
              {g.name}
            </h2>
            <Badge variant="secondary" className="shrink-0">
              {kindBadge(g.kind)}
            </Badge>
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <StatusWindow status={g.status} size="sm" />
            <span className="tabular-nums">
              {g.runningCount} of {g.total} running
            </span>
          </p>
        </div>
        <StatusWindow status={g.status} size="lg" className="mt-1" />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 border-t border-border px-4 py-2 text-xs text-muted-foreground">
        <span className="truncate tabular-nums" title={`${formatPercent(g.cpuPercent)} CPU`}>
          {formatPercent(g.cpuPercent, 0)} CPU
        </span>
        <span className="tabular-nums" title={formatBytes(g.memBytes)}>
          {formatBytes(g.memBytes)}
        </span>
        <span className="w-12 text-right">RAM</span>
      </div>

      {shown.length > 0 ? (
        <ul className="divide-y divide-border border-t border-border">
          {shown.map((c) => (
            <li key={c.id} className="flex min-h-9 items-center gap-2.5 px-4 py-1.5">
              <StatusWindow status={containerStatus(c)} size="sm" />
              <span className="min-w-0 flex-1 truncate text-sm text-foreground" title={c.name}>
                {c.name}
              </span>
              <span className="hidden truncate text-xs text-muted-foreground sm:block" title={c.image}>
                {c.image}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{c.state}</span>
            </li>
          ))}
          {more > 0 ? (
            <li className="px-4 py-1.5 text-xs text-muted-foreground">{more} more</li>
          ) : null}
        </ul>
      ) : (
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
          No containers in this group yet.
        </p>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-border p-2.5">
        <TooltipProvider delayDuration={300}>
          {(["start", "stop", "restart"] as const).map((action) => {
            const state = groupActionState(g, action);
            const isPending = pending === `${action}:${g.key}`;
            const label = ACTION_LABEL[action];
            return (
              <Tooltip key={action}>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`${label} ${g.name}`}
                    data-testid={`project-action-${action}-${testIdFor(g.key)}`}
                    className="h-9 gap-1.5 px-2.5 text-xs max-sm:size-11 max-sm:px-0"
                    disabled={state.disabled || pending !== null}
                    onClick={() => onAction(action)}
                  >
                    {isPending ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    ) : action === "start" ? (
                      <Play className="size-3.5" aria-hidden />
                    ) : action === "stop" ? (
                      <Square className="size-3.5" aria-hidden />
                    ) : (
                      <RotateCw className="size-3.5" aria-hidden />
                    )}
                    <span className="hidden sm:inline">{label}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            );
          })}
        </TooltipProvider>
        {g.kind === "auto" ? (
          <Button
            variant="ghost"
            size="sm"
            className="hidden h-9 px-2.5 text-xs sm:inline-flex"
            onClick={onSaveAuto}
          >
            Save as project
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-9 px-2.5 text-xs"
          onClick={onDetails}
        >
          Details
        </Button>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------

function ImportComposeDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    setError(null);
    const out = await api<{ project: { id: string } }>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "compose",
        composePath: path.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
      }),
    });
    setSaving(false);
    if (out.ok) {
      toast.success("Project imported");
      setPath("");
      setName("");
      onOpenChange(false);
      onDone();
    } else {
      setError(out.error);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import compose file</DialogTitle>
          <DialogDescription>
            Point Home at a compose.yaml on this machine. Its containers join a new project.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="import-path">Compose file path</Label>
            <Input
              id="import-path"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/opt/stacks/media/compose.yaml"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="import-name">Name (optional)</Label>
            <Input
              id="import-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Defaults to the compose project name"
              maxLength={60}
            />
          </div>
          {error ? <p className="text-sm text-status-error">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={saving || !path.trim()}>
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewFolderDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState<LogoPreset>("box");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    setError(null);
    const out = await api<{ project: { id: string } }>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "folder",
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        icon,
      }),
    });
    setSaving(false);
    if (out.ok) {
      toast.success("Folder created");
      setName("");
      setDescription("");
      onOpenChange(false);
      onDone();
    } else {
      setError(out.error);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New folder</DialogTitle>
          <DialogDescription>
            Group any containers under one name — great for utilities and one-off apps.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="folder-name">Name</Label>
            <Input
              id="folder-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Utilities"
              maxLength={60}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="folder-desc">Description (optional)</Label>
            <Input
              id="folder-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
            />
          </div>
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Icon</legend>
            <div className="flex flex-wrap gap-1.5">
              {LOGO_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  title={LOGO_PRESET_LABELS[preset]}
                  aria-pressed={icon === preset}
                  onClick={() => setIcon(preset)}
                  className={cn(
                    "flex size-10 items-center justify-center rounded-lg border transition-colors",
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
          {error ? <p className="text-sm text-status-error">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={saving || !name.trim()}>
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Create folder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
