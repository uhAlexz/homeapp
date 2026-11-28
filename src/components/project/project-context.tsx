"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { apiFetch } from "@/lib/api-client";
import { sumContainerStats, useLiveStats } from "@/lib/live-stats";
import type { ProjectDetail } from "@/lib/stacks/service";

/**
 * Shared data for every tab of the project page (`/projects/[slug]/*`).
 * The layout loads the detail on the server, passes it as `initial`, and this provider keeps it
 * fresh (polls every 5s while visible). Tabs read it with `useProject()` and call `refresh()`
 * after a mutation.
 */
export interface ProjectContextValue {
  detail: ProjectDetail;
  /** Last refresh failed after a successful load; the UI keeps showing `detail`. */
  stale: boolean;
  refresh: () => Promise<void>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

const POLL_MS = 5_000;

export function ProjectProvider({ initial, children }: { initial: ProjectDetail; children: ReactNode }) {
  const [detail, setDetail] = useState(initial);
  const [stale, setStale] = useState(false);
  const idRef = useRef(initial.project.id);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const out = await apiFetch<ProjectDetail>(`/api/projects/${encodeURIComponent(idRef.current)}`);
    if (mine !== seq.current) return;
    if (out.ok) {
      setDetail(out.data);
      setStale(false);
    } else if (out.status !== 401) {
      setStale(true);
    }
  }, []);

  useLiveStats(
    useCallback((stats) => {
      setDetail((prev) => {
        if (!prev.group) return prev;
        const sum = sumContainerStats(prev.group.containers, stats);
        return sum ? { ...prev, group: { ...prev.group, cpuPercent: sum.cpuPercent, memBytes: sum.memBytes } } : prev;
      });
    }, []),
  );

  useEffect(() => {
    const tick = () => {
      if (!document.hidden) void refresh();
    };
    const t = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refresh]);

  return <ProjectContext.Provider value={{ detail, stale, refresh }}>{children}</ProjectContext.Provider>;
}

export function useProject(): ProjectContextValue {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error("useProject() must be used inside <ProjectProvider> (the project page layout).");
  return ctx;
}

/** Tab routes of the project page, in display order. `href` is relative to `/projects/<slug>`. */
export const PROJECT_TABS = [
  { id: "overview", title: "Overview", href: "" },
  { id: "containers", title: "Containers", href: "/containers" },
  { id: "domains", title: "Domains", href: "/domains" },
  { id: "environment", title: "Environment", href: "/environment" },
  { id: "storage", title: "Storage", href: "/storage" },
  { id: "deployments", title: "Deployments", href: "/deployments" },
  { id: "backups", title: "Backups", href: "/backups" },
  { id: "schedules", title: "Schedules", href: "/schedules" },
  { id: "logs", title: "Logs", href: "/logs" },
  { id: "advanced", title: "Advanced", href: "/advanced" },
] as const;

export type ProjectTabId = (typeof PROJECT_TABS)[number]["id"];
