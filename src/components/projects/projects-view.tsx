"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Close, Plus, Projects, Search, Upload, Warning } from "@/components/icons";
import { PageBody, PageHeader } from "@/components/page-header";
import { StatusDot } from "@/components/status-dot";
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
import { useBeforeUnload } from "@/lib/api-client";
import { mergeGroupStats, useLiveStats } from "@/lib/live-stats";
import type { ProjectsOverview } from "@/lib/projects/service";
import { cn } from "@/lib/utils";
import { EmptyState, Spinner } from "./parts";
import { ProjectCard } from "./project-card";
import { ImportComposeDialog, NewFolderDialog, type CreatedProject } from "./project-dialogs";
import { ProjectSheet } from "./project-sheet";
import {
  apiFetch,
  discardMessage,
  parseTab,
  runContainerAction,
  toastFailure,
  writeSearchParams,
  type ContainerAction,
  type DetailTab,
  type DirtySource,
} from "./shared";

/** A navigation held back by the "Discard unsaved changes?" prompt. */
interface PendingNav {
  run: () => void;
  source: DirtySource;
  projectName: string;
}

const HIGHLIGHT_MS = 2_500;
/** Mirrors MAX_COMPOSE_BYTES in stacks/service.ts — kept local to avoid bundling server code. */
const MAX_COMPOSE_FILE_BYTES = 1_000_000;
const COMPOSE_FILE_RE = /\.ya?ml$/i;
/** sessionStorage handoff to the new-project wizard (see COMPOSE_DROP_KEY there). */
const COMPOSE_DROP_KEY = "home.composeDrop";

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

/** Registered projects have their own page; only auto ("Detected") groups and "Ungrouped" use the sheet. */
function isSheetKey(key: string): boolean {
  return key.startsWith("auto:") || key === "ungrouped";
}

/** Old sheet tabs → project page tabs. */
function projectTabPath(tab: DetailTab | null | undefined): string {
  switch (tab) {
    case "logs":
      return "/logs";
    case "environment":
      return "/environment";
    case "settings":
      return "/advanced";
    default:
      return "";
  }
}

function projectPageHref(slugOrId: string, tab?: DetailTab | null, container?: string | null): string {
  const base = `/projects/${encodeURIComponent(slugOrId)}${projectTabPath(tab)}`;
  return tab === "logs" && container ? `${base}?container=${encodeURIComponent(container)}` : base;
}

// ---------------------------------------------------------------------------

export function ProjectsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const openParam = searchParams.get("open");
  const rawTab = searchParams.get("tab");
  /** The sheet only opens for auto/ungrouped groups; project ids redirect to their page. */
  const openKey = openParam !== null && isSheetKey(openParam) ? openParam : null;
  const tab = parseTab(rawTab);
  const logContainer = searchParams.get("container");
  const newParam = searchParams.get("new");

  const [overview, setOverview] = useState<ProjectsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<KindFilter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [pending, setPending] = useState<Record<string, ContainerAction>>({});
  /** Group keys with a "Save as project" request in flight. */
  const [savingAuto, setSavingAuto] = useState<ReadonlySet<string>>(() => new Set());
  /** Card briefly outlined after it was created/saved outside the sheet. */
  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  /** Unsaved form in the detail sheet (reported by EnvEditor / ProjectSettings / FolderContainers). */
  const [dirty, setDirty] = useState<DirtySource | null>(null);
  const [navPrompt, setNavPrompt] = useState<PendingNav | null>(null);
  const [navPromptOpen, setNavPromptOpen] = useState(false);
  /** A file is being dragged over the page — show the compose dropzone overlay. */
  const [dragActive, setDragActive] = useState(false);
  /** True when this page pushed the `?open=` history entry (so closing can go back). */
  const pushedRef = useRef(false);
  /** Request ordering: a slow, older poll must not overwrite a newer result. */
  const seqRef = useRef(0);
  const appliedRef = useRef(0);

  useBeforeUnload(dirty !== null);

  const refresh = useCallback(async (): Promise<boolean> => {
    const seq = ++seqRef.current;
    const out = await apiFetch<ProjectsOverview>("/api/projects");
    if (seq < appliedRef.current) return out.ok;
    appliedRef.current = seq;
    if (out.ok) {
      setOverview(out.data);
      setLoadError(null);
    } else {
      setLoadError(out.error);
    }
    return out.ok;
  }, []);

  const reportDirty = useCallback((source: DirtySource, isDirty: boolean) => {
    setDirty((prev) => (isDirty ? source : prev === source ? null : prev));
  }, []);

  useEffect(() => {
    if (!highlightKey) return;
    const t = window.setTimeout(() => setHighlightKey(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(t);
  }, [highlightKey]);

  useLiveStats(
    useCallback((stats) => {
      setOverview((prev) => (prev ? { ...prev, groups: mergeGroupStats(prev.groups, stats) } : prev));
    }, []),
  );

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

  /** Read a dropped compose file and hand it to /projects/new via sessionStorage. */
  async function importDroppedCompose(files: FileList | null | undefined) {
    const file = [...(files ?? [])].find((f) => COMPOSE_FILE_RE.test(f.name));
    if (!file) {
      toast.error("That doesn't look like a compose file. Drop a .yml or .yaml file.");
      return;
    }
    if (file.size > MAX_COMPOSE_FILE_BYTES) {
      toast.error("That compose file is larger than 1 MB. Import it from a path instead.");
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      toast.error("Couldn't read that file. Try again.");
      return;
    }
    if (!text.trim()) {
      toast.error("That compose file is empty.");
      return;
    }
    try {
      window.sessionStorage.setItem(COMPOSE_DROP_KEY, text);
    } catch {
      toast.error("Couldn't pass the file to the wizard. Use Import compose file instead.");
      return;
    }
    router.push("/projects/new");
  }

  // Full-page compose dropzone: dragging any file over the page shows the overlay;
  // dropping a .yml/.yaml stores it for the wizard and opens /projects/new.
  useEffect(() => {
    let depth = 0;
    const isFileDrag = (e: DragEvent) => e.dataTransfer?.types?.includes("Files") ?? false;
    const onEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      depth += 1;
      setDragActive(true);
    };
    const onOver = (e: DragEvent) => {
      if (isFileDrag(e)) e.preventDefault(); // required so drop fires
    };
    const onLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDrop = (e: DragEvent) => {
      depth = 0;
      setDragActive(false);
      if (!isFileDrag(e)) return;
      e.preventDefault();
      void importDroppedCompose(e.dataTransfer?.files);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- importDroppedCompose uses stable refs/setters only.
  }, []);

  // Old `?open=<projectId>` links (v2 sheet) → the project page. The page resolves ids and slugs.
  useEffect(() => {
    if (openParam === null || isSheetKey(openParam)) return;
    router.replace(projectPageHref(openParam, rawTab ? parseTab(rawTab) : null, logContainer));
  }, [openParam, rawTab, logContainer, router]);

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

  // -- Unsaved changes guard ---------------------------------------------------

  /** Run `go` now, or ask "Discard unsaved changes?" first when a sheet form is dirty. */
  function guard(go: () => void) {
    if (!dirty) {
      go();
      return;
    }
    setNavPrompt({ run: go, source: dirty, projectName: openGroup?.name ?? "this project" });
    setNavPromptOpen(true);
  }

  function discardAndContinue() {
    const prompt = navPrompt;
    setNavPromptOpen(false);
    setDirty(null);
    prompt?.run();
  }

  // -- URL state -------------------------------------------------------------

  function openDetail(key: string, nextTab?: DetailTab) {
    const group = groups.find((g) => g.key === key);
    if (group?.slug || !isSheetKey(key)) {
      router.push(projectPageHref(group?.slug ?? key, nextTab ?? null));
      return;
    }
    const current = new URLSearchParams(window.location.search).get("open");
    const go = () => {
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
    };
    // Switching the sheet to another project would drop its unsaved form.
    if (current && current !== key) guard(go);
    else go();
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
    if (g.containers.length === 0) return;
    setPending((prev) => ({ ...prev, [g.key]: action }));
    const ok = await runContainerAction(action, g.containers, g.name);
    setPending((prev) => {
      const next = { ...prev };
      delete next[g.key];
      return next;
    });
    if (ok) void refresh();
  }

  async function saveAutoGroup(g: ProjectGroup) {
    if (savingAuto.has(g.key)) return;
    setSavingAuto((prev) => new Set(prev).add(g.key));
    const out = await apiFetch<{ project: { id: string; name: string; slug: string } }>("/api/projects", {
      json: {
        type: "compose",
        name: g.name,
        composeProject: g.composeProject,
        ...(g.composePath ? { composePath: g.composePath } : {}),
      },
    });
    // Refresh before clearing the pending flag so the card/sheet swap straight to the project.
    if (out.ok) await refresh();
    setSavingAuto((prev) => {
      const next = new Set(prev);
      next.delete(g.key);
      return next;
    });
    if (!out.ok) {
      toastFailure(out, `Couldn't save ${g.name} as a project.`);
      return;
    }
    const { id, slug } = out.data.project;
    const href = projectPageHref(slug || id);
    if (new URLSearchParams(window.location.search).get("open") === g.key) {
      // The auto group's key disappears: continue on the new project's page.
      toast.success(`Saved ${g.name} as a project`);
      router.push(href);
    } else {
      setHighlightKey(id);
      toast.success(`Saved ${g.name} as a project`, {
        action: { label: "Open", onClick: () => router.push(href) },
      });
    }
  }

  /** Import / new folder succeeded: go to its page. */
  async function onCreated(project: CreatedProject) {
    await refresh();
    router.push(projectPageHref(project.slug ?? project.id));
  }

  async function retry() {
    setRetrying(true);
    await refresh();
    setRetrying(false);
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
          <Button
            variant="outline"
            className={cn(CONTROL_H, "gap-1.5")}
            disabled={retrying}
            onClick={() => void retry()}
          >
            {retrying ? <Spinner /> : null}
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
        description="Create a project to deploy an app, or import a compose file you already run."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild className={cn(CONTROL_H, "gap-1.5")}>
              <Link href="/projects/new">
                <Plus size={16} aria-hidden />
                New project
              </Link>
            </Button>
            <Button variant="outline" className={cn(CONTROL_H, "gap-1.5")} onClick={() => setNewDialog("compose")}>
              <Upload size={16} aria-hidden />
              Import compose file
            </Button>
          </div>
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
            savingAuto={savingAuto.has(g.key)}
            highlighted={highlightKey === g.key}
            href={g.slug ? projectPageHref(g.slug) : undefined}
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
        description="Apps and clusters of stacks, grouped the way you like."
        actions={
          <>
            <Button
              data-testid="add-project-button"
              variant="outline"
              className={cn(CONTROL_H, "gap-1.5")}
              onClick={() => setNewDialog("compose")}
            >
              <Upload size={16} aria-hidden />
              Import compose file
            </Button>
            <Button asChild className={cn(CONTROL_H, "gap-1.5")} data-testid="new-project-button">
              <Link href="/projects/new">
                <Plus size={16} aria-hidden />
                New project
              </Link>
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
                  "aria-pressed:border-input aria-pressed:bg-input/30 aria-pressed:text-foreground aria-pressed:hover:bg-input/30 data-[state=on]:border-input data-[state=on]:bg-input/30 data-[state=on]:text-foreground data-[state=on]:hover:bg-input/30",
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
                placeholder="Filter projects or containers…"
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

        {overview && loadError ? (
          <div
            role="status"
            data-testid="projects-refresh-error"
            className="flex items-center gap-2.5 rounded-lg border border-border bg-card py-1.5 pr-1.5 pl-3 text-sm text-muted-foreground"
          >
            <Warning size={16} aria-hidden className="shrink-0 text-status-error" />
            <span className="min-w-0 flex-1" title={loadError}>
              Couldn&apos;t refresh. Showing the last known state.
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
        onCreated={(p) => void onCreated(p)}
      />
      <NewFolderDialog
        open={newParam === "folder"}
        onOpenChange={(v) => setNewDialog(v ? "folder" : null)}
        onCreated={(p) => void onCreated(p)}
      />

      <ProjectSheet
        group={openGroup}
        loading={overview === null && !loadError}
        loadError={overview === null ? loadError : null}
        retrying={retrying}
        onRetry={() => void retry()}
        allContainers={allContainers}
        open={openKey !== null}
        tab={tab}
        logContainer={logContainer}
        onTabChange={(next) => {
          if (next !== tab) guard(() => setTab(next));
        }}
        onLogContainerChange={setLogContainer}
        onShowLogs={(id) => guard(() => showLogs(id))}
        onClose={(opts) => (opts?.force ? closeDetail() : guard(closeDetail))}
        onChanged={() => void refresh()}
        onDirtyChange={reportDirty}
        savingAuto={openGroup ? savingAuto.has(openGroup.key) : false}
        onSaveAuto={openGroup?.kind === "auto" ? () => void saveAutoGroup(openGroup) : undefined}
      />

      <AlertDialog
        open={navPromptOpen}
        onOpenChange={(v) => {
          if (!v) setNavPromptOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              {navPrompt ? discardMessage(navPrompt.source, navPrompt.projectName) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={discardAndContinue}>
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Full-page compose-file dropzone (window-level listeners in the effect above). */}
      {dragActive ? (
        <div
          aria-hidden="true"
          data-testid="compose-dropzone"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
        >
          <div className="flex h-full w-full items-center justify-center rounded-2xl border-2 border-dashed border-white/40">
            <p className="flex flex-col items-center gap-2 text-center text-white">
              <Upload size={28} aria-hidden />
              <span className="text-base font-medium">Drop the compose file to import it</span>
              <span className="text-sm text-white/60">.yml or .yaml, up to 1 MB</span>
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
