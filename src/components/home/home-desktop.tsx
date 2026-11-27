"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { toast } from "sonner";
import type { DebloatPlan, ProjectGroup } from "@/lib/docker/types";
import type { ProjectsOverview } from "@/lib/projects/service";
import { AddProjectTile, AppTile, AppTileSkeleton } from "./app-tile";
import { ACTION_BATCH, ACTION_DONE, actionDisabled, applyOptimistic, type GroupAction } from "./data";
import { HomeWidgets, type PlanState } from "./home-widgets";
import { SearchPill } from "./search-pill";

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
 */
export function HomeDesktop() {
  const [overview, setOverview] = useState<ProjectsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanState>({ status: "loading" });
  const [pending, setPending] = useState<Record<string, GroupAction>>({});

  // Optimistic updates: responses to requests that started before the latest action change
  // (or while one is in flight) are dropped so a stale poll can't undo the optimistic state.
  const epoch = useRef(0);
  const inflight = useRef(0);

  const refresh = useCallback(async () => {
    const startedAt = epoch.current;
    const out = await api<ProjectsOverview>("/api/projects");
    if (inflight.current > 0 || epoch.current !== startedAt) return;
    if (out.ok && out.data && Array.isArray(out.data.groups)) {
      setOverview(out.data);
      setLoadError(null);
    } else if (!out.ok) {
      setLoadError(out.error);
    }
  }, []);

  const loadPlan = useCallback(async () => {
    const out = await api<DebloatPlan>("/api/debloat/scan");
    if (out.ok && out.data && typeof out.data.totalBytes === "number") {
      setPlan({ status: "ready", plan: out.data });
    } else {
      // Keep the last good scan; only show "unavailable" if we never had one.
      setPlan((prev) => (prev.status === "ready" ? prev : { status: "error" }));
    }
  }, []);

  useEffect(() => {
    // Invoked via .then so setState never runs synchronously in the effect body.
    void Promise.resolve().then(refresh);
    void Promise.resolve().then(loadPlan);
    let lastPlan = Date.now();
    const tick = () => {
      if (document.hidden) return;
      void refresh();
      if (Date.now() - lastPlan >= PLAN_POLL_MS) {
        lastPlan = Date.now();
        void loadPlan();
      }
    };
    const t = window.setInterval(tick, POLL_MS);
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
      let failed = 0;
      for (let i = 0; i < ids.length; i += ACTION_BATCH) {
        const out = await api<{ results: { ok: boolean }[] }>("/api/containers/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ids: ids.slice(i, i + ACTION_BATCH) }),
        });
        if (!out.ok) {
          error = out.error;
          break;
        }
        failed += (out.data?.results ?? []).filter((r) => !r.ok).length;
      }

      inflight.current -= 1;
      epoch.current += 1;
      setPending((p) => {
        const next = { ...p };
        delete next[group.key];
        return next;
      });

      if (error) toast.error(error);
      else if (failed === 0) toast.success(`${ACTION_DONE[action]} ${group.name}`);
      else toast.warning(`${ACTION_DONE[action]} ${group.name}, ${failed} failed`);

      void refresh();
      // Stopping/starting changes what a cleanup could reclaim (exited containers).
      void loadPlan();
    },
    [refresh, loadPlan],
  );

  const groups = overview?.groups ?? null;
  const loading = overview === null && loadError === null;
  const unreachable = overview !== null && !overview.docker.reachable;

  let grid: ReactNode;
  if (overview === null && loadError !== null) {
    grid = (
      <StateCard
        title="Couldn't load your apps"
        action={
          <button type="button" className={PRIMARY_PILL} onClick={() => void refresh()}>
            Try again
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
      <ul className={GRID}>
        {groups.map((g) => (
          <li key={g.key} className="flex w-full justify-center">
            <AppTile group={g} pending={pending[g.key]} onAction={runAction} />
          </li>
        ))}
        <li className="flex w-full justify-center">
          <AddProjectTile />
        </li>
      </ul>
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
        {grid}
      </section>

      <div className="mt-8 flex justify-center md:mt-9 short:mt-6">
        <SearchPill />
      </div>
    </>
  );
}
