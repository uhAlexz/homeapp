"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Close, Folder, Plus, Projects, Search, Warning } from "@/components/icons";
import { PageBody, PageHeader } from "@/components/page-header";
import { StatusDot } from "@/components/status-dot";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Toggle } from "@/components/ui/toggle";
import type { ProjectGroup } from "@/lib/docker/types";
import type { ProjectsOverview } from "@/lib/projects/service";
import { cn } from "@/lib/utils";
import { EmptyState } from "./parts";
import { ProjectCard } from "./project-card";
import { ImportComposeDialog, NewFolderDialog } from "./project-dialogs";
import { ProjectSheet } from "./project-sheet";
import {
  api,
  jsonInit,
  parseTab,
  runContainerAction,
  writeSearchParams,
  type ContainerAction,
  type DetailTab,
} from "./shared";

type KindFilter = "all" | "compose" | "folders" | "unsorted";
type SortKey = "name" | "status" | "cpu" | "memory";
type StatusFilter = "all" | "running" | "partial" | "degraded" | "stopped";

const KIND_FILTERS: [KindFilter, string][] = [
  ["all", "All"],
  ["compose", "Compose"],
  ["folders", "Folders"],
  ["unsorted", "Unsorted"],
];

const SORTS: [SortKey, string][] = [
  ["name", "Sort by name"],
  ["status", "Sort by status"],
  ["cpu", "Sort by CPU"],
  ["memory", "Sort by memory"],
];

const STATUS_FILTERS: [StatusFilter, string][] = [
  ["all", "All statuses"],
  ["running", "Running"],
  ["partial", "Partial"],
  ["degraded", "Degraded"],
  ["stopped", "Stopped"],
];

/** Problems first when sorting by status. */
const STATUS_RANK: Record<ProjectGroup["status"], number> = {
  degraded: 0,
  partial: 1,
  running: 2,
  stopped: 3,
  empty: 4,
};

function matchesKind(g: ProjectGroup, filter: KindFilter): boolean {
  if (filter === "all") return true;
  if (filter === "compose") return g.kind === "compose";
  if (filter === "folders") return g.kind === "folder";
  return g.kind === "auto" || g.kind === "ungrouped";
}

function matchesStatus(g: ProjectGroup, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "stopped") return g.status === "stopped" || g.status === "empty";
  return g.status === filter;
}

function compareGroups(sort: SortKey) {
  const byName = (a: ProjectGroup, b: ProjectGroup) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  return (a: ProjectGroup, b: ProjectGroup): number => {
    // "Ungrouped" always closes the list.
    if (a.kind === "ungrouped" && b.kind !== "ungrouped") return 1;
    if (b.kind === "ungrouped" && a.kind !== "ungrouped") return -1;
    switch (sort) {
      case "status":
        return STATUS_RANK[a.status] - STATUS_RANK[b.status] || byName(a, b);
      case "cpu":
        return b.cpuPercent - a.cpuPercent || byName(a, b);
      case "memory":
        return b.memBytes - a.memBytes || byName(a, b);
      default:
        return byName(a, b);
    }
  };
}

const CONTROL_H = "h-9 max-md:h-11";
// SelectTrigger sizes via data-[size=default]:h-8 (higher specificity), so force the height.
const SELECT_H = "h-9! max-md:h-11!";

// ---------------------------------------------------------------------------

export function ProjectsView() {
  const searchParams = useSearchParams();
  const openKey = searchParams.get("open");
  const tab = parseTab(searchParams.get("tab"));
  const logContainer = searchParams.get("container");
  const newParam = searchParams.get("new");

  const [overview, setOverview] = useState<ProjectsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<KindFilter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [pending, setPending] = useState<Record<string, ContainerAction>>({});
  /** True when this page pushed the `?open=` history entry (so closing can go back). */
  const pushedRef = useRef(false);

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

  useEffect(() => {
    if (!openKey) pushedRef.current = false;
  }, [openKey]);

  const groups = useMemo(() => overview?.groups ?? [], [overview]);
  const allContainers = useMemo(() => groups.flatMap((g) => g.containers), [groups]);
  const openGroup = useMemo(
    () => (openKey ? (groups.find((g) => g.key === openKey) ?? null) : null),
    [groups, openKey],
  );

  const filtersActive = kind !== "all" || status !== "all" || query.trim() !== "";

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups
      .filter((g) => {
        if (!matchesKind(g, kind) || !matchesStatus(g, status)) return false;
        if (!q) return true;
        if (g.name.toLowerCase().includes(q)) return true;
        return g.containers.some(
          (c) => c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q),
        );
      })
      .sort(compareGroups(sort));
  }, [groups, kind, status, query, sort]);

  // -- URL state -------------------------------------------------------------

  function openDetail(key: string, nextTab?: DetailTab) {
    const alreadyOpen = new URLSearchParams(window.location.search).has("open");
    writeSearchParams(
      (p) => {
        p.set("open", key);
        if (nextTab && nextTab !== "containers") p.set("tab", nextTab);
        else p.delete("tab");
        p.delete("container");
        p.delete("new");
      },
      alreadyOpen ? "replace" : "push",
    );
    if (!alreadyOpen) pushedRef.current = true;
  }

  function closeDetail() {
    if (pushedRef.current) {
      pushedRef.current = false;
      window.history.back();
      return;
    }
    writeSearchParams((p) => {
      p.delete("open");
      p.delete("tab");
      p.delete("container");
    });
  }

  function setTab(next: DetailTab) {
    writeSearchParams((p) => {
      if (next === "containers") p.delete("tab");
      else p.set("tab", next);
    });
  }

  function setLogContainer(id: string) {
    writeSearchParams((p) => p.set("container", id));
  }

  function showLogs(containerId: string) {
    writeSearchParams((p) => {
      p.set("tab", "logs");
      p.set("container", containerId);
    });
  }

  function setNewDialog(value: "compose" | "folder" | null) {
    writeSearchParams((p) => {
      if (value) p.set("new", value);
      else p.delete("new");
    });
  }

  // -- Mutations -------------------------------------------------------------

  async function runGroupAction(action: ContainerAction, g: ProjectGroup) {
    const ids = g.containers.map((c) => c.id);
    if (ids.length === 0) return;
    setPending((prev) => ({ ...prev, [g.key]: action }));
    const ok = await runContainerAction(action, ids, g.name);
    setPending((prev) => {
      const next = { ...prev };
      delete next[g.key];
      return next;
    });
    if (ok) void refresh();
  }

  async function saveAutoGroup(g: ProjectGroup) {
    const out = await api<{ project: { id: string } }>(
      "/api/projects",
      jsonInit("POST", {
        type: "compose",
        name: g.name,
        composeProject: g.composeProject,
        ...(g.composePath ? { composePath: g.composePath } : {}),
      }),
    );
    if (!out.ok) {
      toast.error(out.error);
      return;
    }
    toast.success(`Saved ${g.name} as a project`);
    // The auto group's key disappears; keep the sheet on the new project.
    if (new URLSearchParams(window.location.search).get("open") === g.key) {
      writeSearchParams((p) => p.set("open", out.data.project.id));
    }
    void refresh();
  }

  function clearFilters() {
    setKind("all");
    setStatus("all");
    setQuery("");
  }

  // -- Render ------------------------------------------------------------------

  const unreachable = overview !== null && !overview.docker.reachable;

  let content: ReactNode;
  if (!overview) {
    content = loadError ? (
      <EmptyState
        icon={Warning}
        tone="error"
        title="Couldn't load projects"
        description={loadError}
        action={
          <Button variant="outline" className={CONTROL_H} onClick={() => void refresh()}>
            Try again
          </Button>
        }
      />
    ) : (
      <div className="grid gap-4 @xl:grid-cols-2 @4xl:grid-cols-3" aria-busy="true">
        <span className="sr-only">Loading projects</span>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-[9.5rem] rounded-xl" />
        ))}
      </div>
    );
  } else if (groups.length === 0) {
    content = unreachable ? (
      <EmptyState
        icon={Warning}
        tone="error"
        title="Docker isn't reachable"
        description={overview.docker.message ?? "Home can't talk to the Docker socket right now."}
        action={
          <Button variant="outline" className={CONTROL_H} onClick={() => void refresh()}>
            Try again
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={Projects}
        title="No projects yet"
        description="Import a compose file or create a folder to start organising your containers."
        action={
          <Button className={cn(CONTROL_H, "gap-1.5")} onClick={() => setNewDialog("compose")}>
            <Plus size={16} aria-hidden />
            Import compose file
          </Button>
        }
      />
    );
  } else if (visible.length === 0) {
    content = (
      <EmptyState
        icon={Search}
        title="No projects match"
        description="Try a different filter, status or search."
        action={
          <Button variant="outline" className={CONTROL_H} onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    );
  } else {
    content = (
      <div className="grid gap-4 @xl:grid-cols-2 @4xl:grid-cols-3">
        {visible.map((g) => (
          <ProjectCard
            key={g.key}
            group={g}
            pending={pending[g.key]}
            onAction={(a) => void runGroupAction(a, g)}
            onOpen={(t) => openDetail(g.key, t)}
            onSaveAuto={g.kind === "auto" ? () => void saveAutoGroup(g) : undefined}
          />
        ))}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Projects"
        description="Compose stacks and folders, grouped the way you like."
        actions={
          <>
            <Button
              variant="outline"
              className={cn(CONTROL_H, "gap-1.5")}
              onClick={() => setNewDialog("folder")}
            >
              <Folder size={16} aria-hidden />
              New folder
            </Button>
            <Button
              data-testid="add-project-button"
              className={cn(CONTROL_H, "gap-1.5")}
              onClick={() => setNewDialog("compose")}
            >
              <Plus size={16} aria-hidden />
              Import compose file
            </Button>
          </>
        }
      />

      <PageBody className="@container space-y-5">
        <div className="flex flex-col gap-3 @5xl:flex-row @5xl:items-center @5xl:justify-between">
          <div
            role="group"
            aria-label="Filter projects"
            className="flex w-full rounded-lg bg-muted p-[3px] @lg:w-fit"
          >
            {KIND_FILTERS.map(([value, label]) => (
              <Toggle
                key={value}
                size="sm"
                pressed={kind === value}
                onPressedChange={() => setKind(value)}
                className={cn(
                  "flex-1 border border-transparent px-3 text-[13px] text-muted-foreground hover:bg-transparent hover:text-foreground @lg:flex-none max-md:h-10",
                  "aria-pressed:border-input aria-pressed:bg-input/30 aria-pressed:text-foreground aria-pressed:hover:bg-input/30 data-[state=on]:bg-input/30",
                )}
              >
                {label}
              </Toggle>
            ))}
          </div>

          <div className="flex flex-col gap-2 @lg:flex-row @lg:items-center">
            <InputGroup className={cn(CONTROL_H, "@lg:min-w-0 @lg:flex-1 @5xl:w-72 @5xl:flex-none")}>
              <InputGroupInput
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    setQuery("");
                  }
                }}
                placeholder="Filter projects or containers..."
                aria-label="Search projects"
                autoComplete="off"
                spellCheck={false}
              />
              <InputGroupAddon align="inline-end">
                {query ? (
                  <InputGroupButton
                    size="icon-xs"
                    aria-label="Clear search"
                    onClick={() => setQuery("")}
                  >
                    <Close size={14} aria-hidden />
                  </InputGroupButton>
                ) : (
                  <Search size={16} aria-hidden />
                )}
              </InputGroupAddon>
            </InputGroup>

            <div className="grid grid-cols-2 gap-2 @lg:flex">
              <Select value={sort} onValueChange={(v) => setSort(v as SortKey)}>
                <SelectTrigger aria-label="Sort projects" className={cn(SELECT_H, "w-full @lg:w-40")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  {SORTS.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
                <SelectTrigger
                  aria-label="Filter by status"
                  className={cn(SELECT_H, "w-full @lg:w-36")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  {STATUS_FILTERS.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {value !== "all" ? <StatusDot status={value} className="size-2" /> : null}
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {unreachable && groups.length > 0 ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-sm text-muted-foreground"
          >
            <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-status-error" />
            <span className="min-w-0">
              {overview?.docker.message ?? "Docker isn't reachable right now."} Container state
              may be out of date.
            </span>
          </div>
        ) : null}

        {overview && filtersActive ? (
          <p className="sr-only" aria-live="polite">
            {visible.length === 1 ? "1 project shown" : `${visible.length} projects shown`}
          </p>
        ) : null}

        {content}
      </PageBody>

      <ImportComposeDialog
        open={newParam === "compose"}
        onOpenChange={(v) => setNewDialog(v ? "compose" : null)}
        onDone={() => void refresh()}
      />
      <NewFolderDialog
        open={newParam === "folder"}
        onOpenChange={(v) => setNewDialog(v ? "folder" : null)}
        onDone={() => void refresh()}
      />

      <ProjectSheet
        group={openGroup}
        loading={overview === null}
        allContainers={allContainers}
        open={openKey !== null}
        tab={tab}
        logContainer={logContainer}
        onTabChange={setTab}
        onLogContainerChange={setLogContainer}
        onShowLogs={showLogs}
        onClose={closeDetail}
        onChanged={() => void refresh()}
        onSaveAuto={openGroup?.kind === "auto" ? () => void saveAutoGroup(openGroup) : undefined}
      />
    </>
  );
}
