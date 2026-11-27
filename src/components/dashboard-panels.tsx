"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleAlert, Cpu, Inbox, Layers, MemoryStick } from "lucide-react";
import { LogoIcon } from "@/components/logo";
import { StatusWindow } from "@/components/status-window";
import type { ProjectsOverview } from "@/lib/projects/service";
import type { DebloatPlan } from "@/lib/docker/types";
import { formatBytes, formatPercent } from "@/lib/format";
import { testIdFor } from "./projects/testid";

interface ScanResponse {
  totalBytes?: number;
}

function StatBlock({
  label,
  value,
  href,
}: {
  label: string;
  value: string;
  href?: string;
}) {
  const inner = (
    <>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold tracking-tight text-foreground tabular-nums">
        {value}
      </p>
    </>
  );
  if (href) {
    return (
      <Link
        href={href}
        className="block rounded-xl border border-border bg-card/60 p-4 transition-colors hover:border-primary/40"
      >
        {inner}
      </Link>
    );
  }
  return <div className="rounded-xl border border-border bg-card/60 p-4">{inner}</div>;
}

export function DashboardPanels() {
  const [overview, setOverview] = useState<ProjectsOverview | null>(null);
  const [reclaimable, setReclaimable] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch("/api/projects", { cache: "no-store" });
        if (res.ok && active) setOverview((await res.json()) as ProjectsOverview);
      } catch {
        // Keep the last good snapshot; the next poll retries.
      }
    };
    void load();
    const t = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 15_000);
    return () => {
      active = false;
      window.clearInterval(t);
    };
  }, []);

  // Reclaimable space is fetched lazily so it never blocks the dashboard.
  useEffect(() => {
    let active = true;
    void fetch("/api/debloat/scan", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok || !active) return;
        const plan = (await res.json()) as DebloatPlan | ScanResponse;
        if (active && typeof plan.totalBytes === "number") setReclaimable(plan.totalBytes);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (!overview) {
    return (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-busy="true">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-[74px] animate-pulse rounded-xl border border-border bg-card/60" />
        ))}
      </div>
    );
  }

  const groups = overview.groups;
  const running = groups.reduce((n, g) => n + g.runningCount, 0);
  const total = groups.reduce((n, g) => n + g.total, 0);
  const cpu = groups.reduce((n, g) => n + g.cpuPercent, 0);
  const mem = groups.reduce((n, g) => n + g.memBytes, 0);

  return (
    <div className="space-y-8">
      {!overview.docker.reachable ? (
        <section className="flex items-start gap-3 rounded-xl border border-border bg-card p-4">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">
            {overview.docker.message ?? "Docker isn't reachable right now."}
          </p>
        </section>
      ) : null}

      <section aria-label="Overview" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatBlock label="Running containers" value={`${running} of ${total}`} />
        <StatBlock label="CPU" value={formatPercent(cpu, 0)} />
        <StatBlock label="Memory" value={formatBytes(mem)} />
        <StatBlock
          label="Reclaimable space"
          value={reclaimable === null ? "…" : formatBytes(reclaimable)}
          href="/debloat"
        />
      </section>

      {groups.length === 0 ? (
        <section className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="text-sm font-medium text-foreground">No projects yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Add a compose file or folder and its containers will show up here.
          </p>
          <Link
            href="/projects"
            className="mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border px-4 text-sm text-foreground transition-colors hover:bg-muted/50 md:min-h-9"
          >
            Go to Projects
            <ArrowRight className="size-4" aria-hidden />
          </Link>
        </section>
      ) : (
        <section aria-label="Projects">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-base font-medium text-foreground">Projects</h2>
            <Link href="/projects" className="text-sm text-muted-foreground transition-colors hover:text-foreground">
              View all
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {groups.map((g) => (
              <Link
                key={g.key}
                href={`/projects?open=${encodeURIComponent(g.key)}`}
                data-testid={`project-tile-${testIdFor(g.key)}`}
                className="group rounded-xl border border-border bg-card/60 p-4 transition-colors hover:border-primary/40"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="flex size-9 items-center justify-center rounded-[10px] border border-border bg-background text-primary">
                    {g.icon ? (
                      <span className="size-5">
                        <LogoIcon preset={g.icon} />
                      </span>
                    ) : g.kind === "auto" ? (
                      <Layers className="size-5 text-muted-foreground" aria-hidden />
                    ) : g.kind === "ungrouped" ? (
                      <Inbox className="size-5 text-muted-foreground" aria-hidden />
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {g.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </span>
                  <StatusWindow status={g.status} size="lg" />
                </div>
                <p className="mt-3 truncate text-sm font-medium text-foreground" title={g.name}>
                  {g.name}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {g.runningCount} of {g.total} running
                </p>
                <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                  <span className="flex items-center gap-1">
                    <Cpu className="size-3" aria-hidden />
                    {formatPercent(g.cpuPercent, 0)} CPU
                  </span>
                  <span className="flex items-center gap-1">
                    <MemoryStick className="size-3" aria-hidden />
                    {formatBytes(g.memBytes)}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
