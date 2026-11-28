"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import { Warning } from "@/components/icons";
import { StatusDot, type StatusDotStatus } from "@/components/status-dot";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ApiResult } from "@/lib/api-client";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { ContainerSummary, DeploymentStatusKind, StackSourceKind } from "@/lib/docker/types";
import type { ProjectDetail } from "@/lib/stacks/service";
import { cn } from "@/lib/utils";

/** One stack of the project detail (row + live summary). */
export type ProjectStack = ProjectDetail["stacks"][number];

/**
 * Dates arrive as Date objects from the server layout (RSC keeps them) but as ISO strings after
 * a client refresh (JSON). Everything date-ish goes through this.
 */
export function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** `/projects/<slug>` + optional tab segment ("" / "/containers" / "containers"). */
export function projectHref(slug: string, tab?: string): string {
  const base = `/projects/${encodeURIComponent(slug)}`;
  if (!tab) return base;
  return `${base}${tab.startsWith("/") ? tab : `/${tab}`}`;
}

export function deploymentHref(slug: string, deploymentId: string): string {
  return `${projectHref(slug, "deployments")}?deployment=${encodeURIComponent(deploymentId)}`;
}

/** Containers that belong to a stack (compose label match). */
export function stackContainers(detail: ProjectDetail, stack: Pick<ProjectStack, "composeProject">): ContainerSummary[] {
  return (detail.group?.containers ?? []).filter((c) => c.composeProject === stack.composeProject);
}

/** Containers in the project that no stack owns (manual assignments). */
export function otherContainers(detail: ProjectDetail): ContainerSummary[] {
  const owned = new Set(detail.stacks.map((s) => s.composeProject));
  return (detail.group?.containers ?? []).filter((c) => !c.composeProject || !owned.has(c.composeProject));
}

/** Stacks Home can run compose for (it knows the compose file). */
export function hasComposeFile(stack: Pick<ProjectStack, "composePath">): boolean {
  return !!stack.composePath;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const SOURCE_LABEL: Record<StackSourceKind, string> = {
  local: "Compose file",
  inline: "Editor",
  template: "Template",
  git: "Git",
};

export const TRIGGER_LABEL: Record<string, string> = {
  manual: "Manual",
  create: "Create",
  template: "Template",
  git_push: "Git push",
  git_poll: "Git poll",
  schedule: "Schedule",
  rollback: "Rollback",
};

export function triggerLabel(trigger: string): string {
  return TRIGGER_LABEL[trigger] ?? trigger.charAt(0).toUpperCase() + trigger.slice(1).replace(/_/g, " ");
}

const DEPLOYMENT_STATUS: Record<DeploymentStatusKind, { dot: StatusDotStatus; label: string }> = {
  queued: { dot: "partial", label: "Queued" },
  running: { dot: "partial", label: "Running" },
  success: { dot: "running", label: "Succeeded" },
  failed: { dot: "degraded", label: "Failed" },
  cancelled: { dot: "stopped", label: "Cancelled" },
};

export function deploymentStatusLabel(status: DeploymentStatusKind): string {
  return DEPLOYMENT_STATUS[status]?.label ?? status;
}

export function DeploymentStatusDot({ status, className }: { status: DeploymentStatusKind; className?: string }) {
  const s = DEPLOYMENT_STATUS[status] ?? DEPLOYMENT_STATUS.queued;
  return <StatusDot status={s.dot} label={s.label} className={className} />;
}

export function isActiveDeployment(d: Pick<DeploymentView, "status">): boolean {
  return d.status === "queued" || d.status === "running";
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

let clockNow = 0;
let clockTimer: number | null = null;
const clockListeners = new Set<() => void>();

function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  if (clockTimer === null) {
    clockNow = Date.now();
    clockTimer = window.setInterval(() => {
      clockNow = Date.now();
      for (const l of clockListeners) l();
    }, 1_000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== null) {
      window.clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

function getClock() {
  if (clockNow === 0) clockNow = Date.now();
  return clockNow;
}

/** Ticking "now" (1s). 0 during SSR/hydration so relative times never mismatch. */
export function useNow(): number {
  return useSyncExternalStore(subscribeClock, getClock, () => 0);
}

const RTF = typeof Intl !== "undefined" ? new Intl.RelativeTimeFormat("en", { numeric: "auto" }) : null;

export function formatRelative(date: Date, now: number): string {
  const diff = (date.getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return "just now";
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["minute", 60],
    ["hour", 3600],
    ["day", 86400],
    ["week", 604800],
    ["month", 2629800],
    ["year", 31557600],
  ];
  let unit: Intl.RelativeTimeFormatUnit = "minute";
  let size = 60;
  for (const [u, s] of units) {
    if (abs >= s) {
      unit = u;
      size = s;
    }
  }
  const value = Math.round(diff / size);
  return RTF ? RTF.format(value, unit) : `${Math.abs(value)} ${unit}${Math.abs(value) === 1 ? "" : "s"} ago`;
}

export function formatAbsolute(date: Date): string {
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
}

/** "4s", "1m 12s", "2h 3m". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** Relative time ("3 minutes ago") with the absolute time in a tooltip. Renders nothing until hydrated. */
export function RelativeTime({ value, className }: { value: Date | string | number | null | undefined; className?: string }) {
  const now = useNow();
  const date = toDate(value);
  if (!date) return <span className={className}>—</span>;
  if (now === 0) {
    return <time dateTime={date.toISOString()} className={cn("inline-block min-w-12", className)} />;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={date.toISOString()} className={cn("tabular-nums", className)}>
          {formatRelative(date, now)}
        </time>
      </TooltipTrigger>
      <TooltipContent>{formatAbsolute(date)}</TooltipContent>
    </Tooltip>
  );
}

/** Deployment duration; ticks while it's still running. */
export function DeploymentDuration({ deployment, className }: { deployment: Pick<DeploymentView, "startedAt" | "finishedAt" | "status">; className?: string }) {
  const now = useNow();
  const start = toDate(deployment.startedAt as Date | string);
  const end = toDate(deployment.finishedAt as Date | string | null);
  if (!start) return <span className={className}>—</span>;
  if (!end && (now === 0 || !isActiveDeployment(deployment))) return <span className={className}>—</span>;
  return <span className={cn("tabular-nums", className)}>{formatDuration((end?.getTime() ?? now) - start.getTime())}</span>;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

type ApiFailure = Extract<ApiResult<unknown>, { ok: false }>;

/** Error toast with the server hint underneath. Skips 401 (apiFetch already redirects). */
export function toastApiError(out: ApiFailure, prefix?: string): void {
  if (out.status === 401) return;
  toast.error(prefix ? `${prefix} ${out.error}` : out.error, {
    ...(out.hint ? { description: out.hint } : {}),
    duration: 8_000,
  });
}

/**
 * What happened + hint + next step, as a bordered callout. Used for deployment errors,
 * failed loads and form-level server errors.
 */
export function ErrorCallout({
  title,
  message,
  hint,
  action,
  className,
  id,
  tone = "error",
  "data-testid": testId,
}: {
  title?: ReactNode;
  message: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  className?: string;
  id?: string;
  tone?: "error" | "warning";
  "data-testid"?: string;
}) {
  return (
    <div
      id={id}
      role="alert"
      tabIndex={-1}
      data-testid={testId}
      className={cn(
        "flex items-start gap-3 rounded-lg border bg-card px-3.5 py-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        tone === "error" ? "border-status-error/40" : "border-status-warning/40",
        className,
      )}
    >
      <Warning
        size={16}
        aria-hidden
        className={cn("mt-0.5 shrink-0", tone === "error" ? "text-status-error" : "text-status-warning")}
      />
      <div className="min-w-0 flex-1 space-y-1">
        {title ? <p className="font-medium text-foreground">{title}</p> : null}
        <p className={cn("break-words", title ? "text-muted-foreground" : "text-foreground")}>{message}</p>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        {action ? <div className="pt-1.5">{action}</div> : null}
      </div>
    </div>
  );
}

/** Small "N of M running" text. */
export function runningText(running: number, total: number): string {
  if (total === 0) return "No containers";
  return `${running} of ${total} running`;
}
