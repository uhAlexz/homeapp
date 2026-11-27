"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Cpu, Memory, Storage, type IconComponent } from "@/components/icons";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import type { DebloatPlan, ProjectGroup } from "@/lib/docker/types";
import { formatBytes, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  SHARE_OPACITY,
  homeTotals,
  memoryShares,
  reclaimShares,
  type Share,
} from "./data";
import { UsageRing, type RingSegment } from "./usage-ring";

const LABEL_SHADOW = "[text-shadow:0_1px_3px_rgb(0_0_0/0.5)]";

export type PlanState =
  | { status: "loading" }
  | { status: "ready"; plan: DebloatPlan }
  | { status: "error" };

/** Umbrel widget: a frosted glass tile with its label underneath. */
function Widget({
  label,
  testId,
  busy,
  children,
}: {
  label: string;
  testId: string;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="flex w-[74%] max-w-72 shrink-0 snap-center flex-col items-center gap-2 sm:w-[46%] md:w-auto md:max-w-none"
    >
      <section
        aria-label={label}
        aria-busy={busy || undefined}
        className="glass relative h-[116px] w-full overflow-hidden rounded-3xl p-4 text-white md:h-[124px]"
      >
        {children}
      </section>
      <p aria-hidden="true" className={cn("text-xs font-medium text-white/80", LABEL_SHADOW)}>
        {label}
      </p>
    </div>
  );
}

function toSegments(shares: Share[]): RingSegment[] {
  return shares.map((s, i) => ({
    fraction: s.fraction,
    opacity: SHARE_OPACITY[Math.min(i, SHARE_OPACITY.length - 1)],
  }));
}

function sharesTitle(shares: Share[]): string | undefined {
  if (shares.length === 0) return undefined;
  return shares.map((s) => `${s.label}: ${formatBytes(s.bytes)}`).join("\n");
}

// ---------------------------------------------------------------------------

function ContainersBody({ groups, unavailable }: { groups: ProjectGroup[]; unavailable: boolean }) {
  const { running, total } = homeTotals(groups);
  const apps = groups.filter((g) => g.total > 0).length;
  const pct = total > 0 ? (running / total) * 100 : 0;
  return (
    <div className="flex h-full flex-col">
      <p className="text-xs text-white/55">
        {unavailable ? "Docker unavailable" : `${apps} ${apps === 1 ? "app" : "apps"}`}
      </p>
      <p className="mt-auto flex items-baseline gap-1.5">
        <span className="text-3xl font-semibold leading-none tracking-tight tabular-nums">
          {unavailable ? "—" : running}
        </span>
        <span className="text-sm text-white/60 tabular-nums">
          {unavailable ? "" : `of ${total} running`}
        </span>
      </p>
      <Progress
        value={pct}
        aria-label="Running containers"
        className="mt-3 h-1 bg-white/15"
      />
    </div>
  );
}

function Gauge({
  icon: Icon,
  label,
  value,
  ring,
  title,
}: {
  icon: IconComponent;
  label: string;
  value: string;
  ring: { value: number } | { segments: RingSegment[] };
  title?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1.5" title={title}>
      <div className="relative size-11">
        <UsageRing {...ring} size={44} stroke={4} />
        <Icon size={16} aria-hidden className="absolute inset-0 m-auto text-white/70" />
      </div>
      <div className="min-w-0 text-center leading-tight">
        <p className="truncate text-xs font-semibold text-white tabular-nums">{value}</p>
        <p className="truncate text-[11px] text-white/55">{label}</p>
      </div>
    </div>
  );
}

function UsageBody({
  groups,
  plan,
  unavailable,
}: {
  groups: ProjectGroup[];
  plan: PlanState;
  unavailable: boolean;
}) {
  const { cpuPercent, memBytes } = homeTotals(groups);
  const mem = memoryShares(groups);
  const reclaim = plan.status === "ready" ? reclaimShares(plan.plan) : [];
  const reclaimValue =
    plan.status === "ready" ? formatBytes(plan.plan.totalBytes) : plan.status === "loading" ? "…" : "—";
  return (
    <div className="grid h-full grid-cols-3 items-center gap-1">
      <Gauge
        icon={Cpu}
        label="CPU"
        value={unavailable ? "—" : formatPercent(cpuPercent, 0)}
        ring={{ value: unavailable ? 0 : cpuPercent / 100 }}
        title="CPU used by running containers (100% = one core)"
      />
      <Gauge
        icon={Memory}
        label="Memory"
        value={unavailable ? "—" : formatBytes(memBytes)}
        ring={{ segments: toSegments(mem) }}
        title={sharesTitle(mem) ?? "Memory used by running containers"}
      />
      <Gauge
        icon={Storage}
        label="Reclaimable"
        value={reclaimValue}
        ring={{ segments: toSegments(reclaim) }}
        title={sharesTitle(reclaim) ?? "Space a cleanup can free"}
      />
    </div>
  );
}

function StorageBody({ plan }: { plan: PlanState }) {
  if (plan.status === "loading") {
    return (
      <div className="flex h-full flex-col">
        <Skeleton className="h-3 w-20 rounded-full bg-white/10" />
        <Skeleton className="mt-auto h-7 w-24 rounded-md bg-white/10" />
        <Skeleton className="mt-3 h-1 w-full rounded-full bg-white/10" />
      </div>
    );
  }
  const ready = plan.status === "ready";
  const total = ready ? plan.plan.totalBytes : 0;
  const shares = ready ? reclaimShares(plan.plan) : [];
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-white/55">{ready ? "Reclaimable" : "Scan unavailable"}</p>
        <Link
          href="/debloat"
          className="-my-2 -mr-2 inline-flex min-h-8 items-center rounded-full px-2 text-xs font-medium text-white/80 transition-colors duration-150 ease-standard hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          {ready && total > 0 ? "Clean up" : "Review"}
        </Link>
      </div>
      <p className="mt-auto text-3xl font-semibold leading-none tracking-tight tabular-nums">
        {ready ? formatBytes(total) : "—"}
      </p>
      <div
        role="img"
        aria-label={
          shares.length > 0
            ? shares.map((s) => `${s.label} ${formatBytes(s.bytes)}`).join(", ")
            : "Nothing to clean up"
        }
        title={sharesTitle(shares)}
        className="mt-3 flex h-1 w-full gap-0.5 overflow-hidden rounded-full bg-white/15"
      >
        {shares.map((s, i) => (
          <span
            key={s.label}
            className="h-full first:rounded-l-full last:rounded-r-full"
            style={{
              width: `${Math.max(s.fraction * 100, 2)}%`,
              backgroundColor: `rgb(255 255 255 / ${SHARE_OPACITY[Math.min(i, SHARE_OPACITY.length - 1)]})`,
            }}
          />
        ))}
      </div>
    </div>
  );
}

function WidgetSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <Skeleton className="h-3 w-16 rounded-full bg-white/10" />
      <Skeleton className="mt-auto h-7 w-20 rounded-md bg-white/10" />
      <Skeleton className="mt-3 h-1 w-full rounded-full bg-white/10" />
    </div>
  );
}

function UsageSkeleton() {
  return (
    <div className="grid h-full grid-cols-3 items-center gap-1">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex flex-col items-center gap-2">
          <Skeleton className="size-11 rounded-full bg-white/10" />
          <Skeleton className="h-2.5 w-10 rounded-full bg-white/10" />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

/**
 * Row of three glass widgets (Containers, Live usage, Storage). On phones it becomes a
 * horizontal scroll-snap row; from md up a centred three-column grid.
 */
export function HomeWidgets({
  groups,
  loading,
  unavailable,
  plan,
}: {
  /** null while the first /api/projects response is pending. */
  groups: ProjectGroup[] | null;
  loading: boolean;
  unavailable: boolean;
  plan: PlanState;
}) {
  const g = groups ?? [];
  return (
    <div
      className={cn(
        "-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:scroll-px-6 sm:px-6",
        "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        "md:mx-auto md:grid md:max-w-3xl md:grid-cols-3 md:gap-4 md:overflow-visible md:px-0 md:pb-0",
      )}
    >
      <Widget label="Containers" testId="home-widget-containers" busy={loading}>
        {loading ? <WidgetSkeleton /> : <ContainersBody groups={g} unavailable={unavailable} />}
      </Widget>
      <Widget label="Live usage" testId="home-widget-usage" busy={loading}>
        {loading ? <UsageSkeleton /> : <UsageBody groups={g} plan={plan} unavailable={unavailable} />}
      </Widget>
      <Widget label="Storage" testId="home-widget-storage" busy={plan.status === "loading"}>
        <StorageBody plan={plan} />
      </Widget>
    </div>
  );
}
