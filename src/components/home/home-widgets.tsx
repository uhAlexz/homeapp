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
  className,
  children,
}: {
  label: string;
  testId: string;
  busy?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div data-testid={testId} className={cn("flex min-w-0 flex-col items-center gap-2", className)}>
      <section
        aria-label={label}
        aria-busy={busy || undefined}
        className="glass relative h-[104px] w-full overflow-hidden rounded-3xl p-3.5 text-white sm:h-[116px] sm:p-4 md:h-[124px] md:short:h-[112px]"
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
        <span className="text-2xl font-semibold leading-none tracking-tight tabular-nums sm:text-3xl">
          {unavailable ? "—" : running}
        </span>
        <span className="truncate text-[13px] text-white/60 tabular-nums sm:text-sm">
          {unavailable ? "" : `of ${total} running`}
        </span>
      </p>
      <Progress
        value={pct}
        aria-label="Running containers"
        className="mt-2.5 h-1 bg-white/15 sm:mt-3"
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
        <p className="min-w-0 truncate text-xs text-white/55">{ready ? "Reclaimable" : "Scan unavailable"}</p>
        <Link
          href="/debloat"
          className="-my-2 -mr-2 inline-flex min-h-8 items-center rounded-full px-2 text-xs font-medium text-white/80 transition-colors duration-150 ease-standard hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          {ready && total > 0 ? "Clean up" : "Review"}
        </Link>
      </div>
      <p className="mt-auto text-2xl font-semibold leading-none tracking-tight tabular-nums sm:text-3xl">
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
        className="mt-2.5 flex h-1 w-full gap-0.5 overflow-hidden rounded-full bg-white/15 sm:mt-3"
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
 * Three glass widgets (Containers, Live usage, Storage). Phones (<640px): a 2-column grid with
 * Containers + Storage side by side and Live usage full width below (no horizontal scroll);
 * from sm up a single row of three, centred and capped from md.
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
    <div className="mx-auto grid w-full max-w-[23rem] grid-cols-2 gap-x-3 gap-y-3 sm:max-w-3xl sm:grid-cols-3 md:gap-4">
      <Widget label="Containers" testId="home-widget-containers" busy={loading}>
        {loading ? <WidgetSkeleton /> : <ContainersBody groups={g} unavailable={unavailable} />}
      </Widget>
      <Widget
        label="Live usage"
        testId="home-widget-usage"
        busy={loading}
        className="order-last col-span-2 sm:order-none sm:col-span-1"
      >
        {loading ? <UsageSkeleton /> : <UsageBody groups={g} plan={plan} unavailable={unavailable} />}
      </Widget>
      <Widget label="Storage" testId="home-widget-storage" busy={plan.status === "loading"}>
        <StorageBody plan={plan} />
      </Widget>
    </div>
  );
}
