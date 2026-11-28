"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { toast } from "sonner";
import type { DebloatPlan, ProjectGroup } from "@/lib/docker/types";
import type { ContainerActionResult, ProjectsOverview } from "@/lib/projects/service";
import { apiFetch } from "@/lib/api-client";
import { applyGridOrder, moveKey, type GridPrefs } from "@/lib/grid-prefs";
import { mergeGroupStats, useLiveStats } from "@/lib/live-stats";
import { cn } from "@/lib/utils";
import { AddProjectTile, AppTile, AppTileSkeleton } from "./app-tile";
import {
  ACTION_BATCH,
  actionDisabled,
  actionSummary,
  applyOptimistic,
  type GroupAction,
} from "./data";
import { HomeWidgets, type PlanState } from "./home-widgets";
import { SearchPill } from "./search-pill";

const POLL_MS = 5_000;
const PLAN_POLL_MS = 60_000;

/** Centred grid: 4 columns on phones and tablets, 6 from lg (Umbrel proportions). */
const GRID =
  "mx-auto grid w-full max-w-[23rem] grid-cols-4 justify-items-center gap-x-2 gap-y-6 md:max-w-[34rem] md:gap-x-4 md:gap-y-7 lg:max-w-[56rem] lg:grid-cols-6 lg:gap-x-6 lg:gap-y-8 lg:short:gap-y-6";

function StateCard({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="glass mx-auto w-full max-w-md rounded-3xl p-6 text-center text-white">
      <p className="text-base font-medium">{title}</p>
      <div className="mt-1.5 text-sm text-white/65">{children}</div>
      {action ? <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}

const PRIMARY_PILL =
  "inline-flex min-h-11 items-center justify-center rounded-full bg-white px-4 text-sm font-medium text-black transition-[background-color,scale] duration-150 ease-standard hover:bg-white/90 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black md:min-h-9";
const GLASS_PILL =
  "glass inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-medium text-white transition-[background-color,scale] duration-150 ease-standard hover:bg-white/10 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 md:min-h-9";

/**
 * Client part of the Umbrel-style Home: widgets row, app grid and the search pill.
 * Polls /api/projects every 5s while the tab is visible; reclaimable space every minute.
 * `gridPrefs` comes from instance settings (order, tint, icon size, open-app behaviour).
 */
export function HomeDesktop({ gridPrefs }: { gridPrefs: GridPrefs | null }) {
  const [overview, setOverview] = useState<ProjectsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Set when a poll fails after data was loaded: the grid keeps the last known state.
  const [stale, setStale] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [plan, setPlan] = useState<PlanState>({ status: "loading" });
  const [pending, setPending] = useState<Record<string, GroupAction>>({});

  // App grid prefs: saved tile order (state mirrors the prop so drags stay put until
  // the PATCH lands), edit mode and the in-flight drag.
  const [order, setOrder] = useState<string[]>(gridPrefs?.order ?? []);
  const [editing, setEditing] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const orderRef = useRef(order);
  const dragRef = useRef<{ index: number } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    orderRef.current = gridPrefs?.order ?? [];
    setOrder(orderRef.current);
  }, [gridPrefs]);

  const iconSize = gridPrefs?.iconSize ?? "md";
  const mono = gridPrefs?.tint === "mono";
  const openApp = gridPrefs?.openApp === true;

  // Optimistic updates: responses to requests that started before the latest action change
  // (or while one is in flight) are dropped so a stale poll can't undo the optimistic state.
  const epoch = useRef(0);
  const inflight = useRef(0);
  const loaded = useRef(false);
  // After a 401 apiFetch is already redirecting to /login: stop polling.
  const signedOut = useRef(false);

  const refresh = useCallback(async () => {
    if (signedOut.current) return;
    const startedAt = epoch.current;
    const out = await apiFetch<ProjectsOverview>("/api/projects");
    if (out.status === 401) {
      signedOut.current = true;
      return;
    }
    if (inflight.current > 0 || epoch.current !== startedAt) return;
    if (out.ok && out.data && Array.isArray(out.data.groups)) {
      loaded.current = true;
      setOverview(out.data);
      setLoadError(null);
      setStale(false);
    } else if (!out.ok) {
      if (loaded.current) setStale(true);
      else setLoadError(out.error);
    }
  }, []);

  useLiveStats(
    useCallback((stats) => {
      if (inflight.current > 0) return; // don't fight an in-flight optimistic action
      setOverview((prev) => (prev ? { ...prev, groups: mergeGroupStats(prev.groups, stats) } : prev));
    }, []),
  );

  const loadPlan = useCallback(async () => {
    if (signedOut.current) return;
    const out = await apiFetch<DebloatPlan>("/api/debloat/scan");
    if (out.status === 401) {
      signedOut.current = true;
      return;
    }
    if (out.ok && out.data && typeof out.data.totalBytes === "number") {
      setPlan({ status: "ready", plan: out.data });
    } else {
      // Keep the last good scan; only show "unavailable" if we never had one.
      setPlan((prev) => (prev.status === "ready" ? prev : { status: "error" }));
    }
  }, []);

  const retry = useCallback(async () => {
    setRetrying(true);
    await refresh();
    setRetrying(false);
  }, [refresh]);

  useEffect(() => {
    // Invoked via .then so setState never runs synchronously in the effect body.
    void Promise.resolve().then(refresh);
    void Promise.resolve().then(loadPlan);
    let lastPlan = Date.now();
    let t = 0;
    const tick = () => {
      if (signedOut.current) {
        window.clearInterval(t);
        return;
      }
      if (document.hidden) return;
      void refresh();
      if (Date.now() - lastPlan >= PLAN_POLL_MS) {
        lastPlan = Date.now();
        void loadPlan();
      }
    };
    t = window.setInterval(tick, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, loadPlan]);

  const runAction = useCallback(
    async (group: ProjectGroup, action: GroupAction) => {
      if (actionDisabled(group, action)) return;
      const ids = group.containers.map((c) => c.id);
      inflight.current += 1;
      epoch.current += 1;
      setPending((p) => ({ ...p, [group.key]: action }));
      setOverview((o) => (o ? { ...o, groups: applyOptimistic(o.groups, group.key, action) } : o));

      let error: string | null = null;
      const results: ContainerActionResult[] = [];
      for (let i = 0; i < ids.length; i += ACTION_BATCH) {
        const out = await apiFetch<{ results: ContainerActionResult[] }>("/api/containers/actions", {
          method: "POST",
          json: { action, ids: ids.slice(i, i + ACTION_BATCH) },
        });
        if (!out.ok) {
          if (out.status === 401) signedOut.current = true;
          error = out.error;
          break;
        }
        results.push(...(out.data?.results ?? []));
      }

      inflight.current -= 1;
      epoch.current += 1;
      setPending((p) => {
        const next = { ...p };
        delete next[group.key];
        return next;
      });

      // A 401 is already redirecting to /login (with its own toast).
      if (signedOut.current) return;

      const summary = actionSummary(group, action, ids, results, error);
      const description = summary.description ? (
        <span className="whitespace-pre-line">{summary.description}</span>
      ) : undefined;
      if (summary.kind === "success") toast.success(summary.title);
      else if (summary.kind === "partial") toast.warning(summary.title, { description, duration: 10_000 });
      else toast.error(summary.title, { description, duration: 10_000 });

      void refresh();
      // Stopping/starting changes what a cleanup could reclaim (exited containers).
      void loadPlan();
    },
    [refresh, loadPlan],
  );

  const groups = overview?.groups ?? null;
  const loading = overview === null && loadError === null;
  const unreachable = overview !== null && !overview.docker.reachable;

  /** Tiles in the user's saved order (unknown groups append at the end). */
  const orderedGroups = useMemo(() => (groups ? applyGridOrder(groups, order) : null), [groups, order]);

  /** Persist the visible order into instance_settings.grid_prefs.order. */
  const persistOrder = useCallback(async (keys: string[], fallback: string[]) => {
    // Nothing changed → nothing to save (leaving edit mode calls this unconditionally).
    if (keys.length === fallback.length && keys.every((k, i) => k === fallback[i])) return;
    const out = await apiFetch("/api/settings", {
      method: "PATCH",
      json: { gridPrefs: { order: keys } },
    });
    if (!out.ok) {
      toast.error("Couldn't save the app order. Try again.");
      orderRef.current = fallback;
      setOrder(fallback);
    }
  }, []);

  // -- Pointer-based drag reorder (edit mode) --------------------------------
  // Hand-rolled: pointer capture on the <li>, hit-test siblings on move, persist on release.

  const onTilePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLLIElement>, index: number) => {
      if (!editing || e.button !== 0) return;
      e.preventDefault(); // no link navigation, no text selection, no scroll start
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { index };
      setDragKey(orderedGroups?.[index]?.key ?? null);
    },
    [editing, orderedGroups],
  );

  const onTilePointerMove = useCallback((e: ReactPointerEvent<HTMLLIElement>) => {
    const drag = dragRef.current;
    const list = listRef.current;
    if (!drag || !list) return;
    const items = [...list.querySelectorAll<HTMLElement>("[data-grid-key]")];
    const over = items.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    if (over === -1 || over === drag.index) return;
    const next = moveKey(items.map((el) => el.dataset.gridKey!), drag.index, over);
    drag.index = over;
    orderRef.current = next;
    setOrder(next);
  }, []);

  const onTilePointerEnd = useCallback(() => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragKey(null);
    void persistOrder(orderRef.current, gridPrefs?.order ?? []);
  }, [persistOrder, gridPrefs]);

  const toggleEditing = useCallback(() => {
    if (editing) {
      // Leaving edit mode commits whatever order is on screen.
      dragRef.current = null;
      setDragKey(null);
      void persistOrder(orderRef.current, gridPrefs?.order ?? []);
    }
    setEditing(!editing);
  }, [editing, persistOrder, gridPrefs]);

  let grid: ReactNode;
  if (overview === null && loadError !== null) {
    grid = (
      <StateCard
        title="Couldn't load your apps"
        action={
          <button
            type="button"
            className={PRIMARY_PILL}
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={() => void retry()}
          >
            {retrying ? "Trying again…" : "Try again"}
          </button>
        }
      >
        {loadError}
      </StateCard>
    );
  } else if (loading || groups === null) {
    grid = (
      <ul aria-busy="true" aria-label="Loading apps" className={GRID}>
        {Array.from({ length: 6 }).map((_, i) => (
          <li key={i} className="flex w-full justify-center">
            <AppTileSkeleton />
          </li>
        ))}
      </ul>
    );
  } else if (unreachable) {
    grid = (
      <StateCard
        title="Docker isn't reachable"
        action={
          <Link href="/projects" className={PRIMARY_PILL}>
            Go to Projects
          </Link>
        }
      >
        {overview?.docker.message ?? "Home can't talk to Docker right now."} Your apps show up
        here as soon as the connection is back.
      </StateCard>
    );
  } else if (groups.length === 0) {
    grid = (
      <StateCard
        title="No apps yet"
        action={
          <>
            <Link href="/projects?new=compose" data-testid="home-add-project" className={PRIMARY_PILL}>
              Add project
            </Link>
            <Link href="/projects" className={GLASS_PILL}>
              Go to Projects
            </Link>
          </>
        }
      >
        Add a compose project or start a container and it shows up here as an app.
      </StateCard>
    );
  } else {
    grid = (
      <>
        {/* Edit mode toggle + hint: mirrors Umbrel's long-press-to-reorder affordance,
            exposed as a button so it's discoverable on desktop too. */}
        <div className="mx-auto mb-4 flex w-full max-w-[56rem] items-center justify-end gap-3">
          {editing ? (
            <p className="mr-auto text-sm text-white/60">Drag tiles to reorder them.</p>
          ) : null}
          <button
            type="button"
            className={cn(GLASS_PILL, "min-h-9 px-3 md:min-h-8")}
            aria-pressed={editing}
            data-testid="home-grid-edit"
            onClick={toggleEditing}
          >
            {editing ? "Done" : "Edit grid"}
          </button>
        </div>
        <ul ref={listRef} className={cn(GRID, editing && "select-none")}>
          {(orderedGroups ?? groups).map((g, i) => (
            <li
              key={g.key}
              data-grid-key={g.key}
              className={cn(
                "flex w-full justify-center",
                editing && "cursor-grab touch-none",
                dragKey === g.key && "z-10 opacity-80",
              )}
              onPointerDown={editing ? (e) => onTilePointerDown(e, i) : undefined}
              onPointerMove={editing ? onTilePointerMove : undefined}
              onPointerUp={editing ? onTilePointerEnd : undefined}
              onPointerCancel={editing ? onTilePointerEnd : undefined}
            >
              <AppTile
                group={g}
                pending={pending[g.key]}
                onAction={runAction}
                size={iconSize}
                mono={mono}
                openApp={openApp}
                editing={editing}
                dragging={dragKey === g.key}
              />
            </li>
          ))}
          <li className="flex w-full justify-center">
            <AddProjectTile size={iconSize} />
          </li>
        </ul>
      </>
    );
  }

  return (
    <>
      <section aria-label="Overview" className="mt-8 w-full md:mt-9 short:mt-6">
        <HomeWidgets
          groups={groups}
          loading={loading}
          unavailable={unreachable || (overview === null && loadError !== null)}
          plan={plan}
        />
      </section>

      <section aria-label="Apps" className="mt-9 w-full md:mt-10 short:mt-7">
        {/* Live region stays mounted so screen readers announce the banner when it appears. */}
        <div role="status" aria-live="polite" className="empty:hidden">
          {stale && overview !== null ? (
            <div
              data-testid="home-stale-banner"
              className="glass mx-auto mb-6 flex w-full max-w-md items-center justify-between gap-3 rounded-2xl py-1.5 pl-4 pr-1.5 text-sm text-white md:mb-7"
            >
              <span className="min-w-0 text-white/80">
                Can&apos;t reach Home right now. Showing the last known state.
              </span>
              <button
                type="button"
                className={cn(GLASS_PILL, "min-h-9 shrink-0 px-3 md:min-h-8")}
                disabled={retrying}
                aria-busy={retrying || undefined}
                onClick={() => void retry()}
              >
                {retrying ? "Retrying…" : "Retry"}
              </button>
            </div>
          ) : null}
        </div>
        {grid}
      </section>

      <div className="mt-8 flex justify-center md:mt-9 short:mt-6">
        <SearchPill />
      </div>
    </>
  );
}
