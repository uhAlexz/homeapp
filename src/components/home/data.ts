/**
 * Pure helpers for the Home desktop (no React): group actions, optimistic updates,
 * status copy and widget aggregates. Safe to unit test.
 */
import type {
  ContainerState,
  ContainerSummary,
  DebloatCategory,
  DebloatPlan,
  ProjectGroup,
} from "@/lib/docker/types";
import { aggregateStatus } from "@/lib/projects/grouping";

export type GroupAction = "start" | "stop" | "restart";

export const ACTION_LABEL: Record<GroupAction, string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
};

export const ACTION_DONE: Record<GroupAction, string> = {
  start: "Started",
  stop: "Stopped",
  restart: "Restarted",
};

/** Lower-case verb for error copy ("Couldn't start immich"). */
export const ACTION_VERB: Record<GroupAction, string> = {
  start: "start",
  stop: "stop",
  restart: "restart",
};

/** The actions API accepts at most this many ids per request. */
export const ACTION_BATCH = 100;

/** Per-container outcome from POST /api/containers/actions (see ContainerActionResult). */
export interface ActionOutcome {
  id: string;
  ok: boolean;
  error?: string;
}

export interface ActionSummary {
  kind: "success" | "partial" | "error";
  title: string;
  /** Failure reasons, one per failed container (shown as the toast description). */
  description?: string;
}

const MAX_NAMED_FAILURES = 3;

/**
 * Toast copy for a finished group action.
 * - all ok → "Started immich"
 * - some failed → "Started 3 of 4 in immich." + "immich-machine-learning failed: <error>"
 * - all failed → "Couldn't start immich" + reasons
 * `results` holds one outcome per id that was attempted; ids never attempted (a batch
 * request failed) are reported as failed with `requestError`.
 */
export function actionSummary(
  group: Pick<ProjectGroup, "name" | "containers">,
  action: GroupAction,
  ids: string[],
  results: ActionOutcome[],
  requestError: string | null,
): ActionSummary {
  const names = new Map<string, string>();
  for (const c of group.containers) {
    names.set(c.id, c.name);
    names.set(c.name, c.name);
  }
  const outcomes: ActionOutcome[] = [...results];
  const seen = new Set(results.map((r) => r.id));
  if (requestError) {
    for (const id of ids) {
      if (!seen.has(id) && !seen.has(names.get(id) ?? "")) {
        outcomes.push({ id, ok: false, error: requestError });
      }
    }
  }
  const total = Math.max(ids.length, outcomes.length);
  const failed = outcomes.filter((r) => !r.ok);
  const okCount = total - failed.length;

  if (failed.length === 0) return { kind: "success", title: `${ACTION_DONE[action]} ${group.name}` };

  // Same reason for everything (typically "Couldn't reach Home…"): say it once.
  const reasons = new Set(failed.map((f) => f.error ?? "Docker request failed"));
  let description: string;
  if (okCount === 0 && reasons.size === 1) {
    description = [...reasons][0];
  } else {
    const lines = failed.slice(0, MAX_NAMED_FAILURES).map((f) => {
      const name = names.get(f.id) ?? f.id.slice(0, 12);
      return `${name} failed: ${f.error ?? "Docker request failed"}`;
    });
    if (failed.length > MAX_NAMED_FAILURES) lines.push(`${failed.length - MAX_NAMED_FAILURES} more failed.`);
    description = lines.join("\n");
  }

  if (okCount === 0) {
    return { kind: "error", title: `Couldn't ${ACTION_VERB[action]} ${group.name}`, description };
  }
  return {
    kind: "partial",
    title: `${ACTION_DONE[action]} ${okCount} of ${total} in ${group.name}.`,
    description,
  };
}

const STOPPED_STATES: ReadonlySet<ContainerState> = new Set(["exited", "created", "dead"]);

export function isStoppedState(state: ContainerState): boolean {
  return STOPPED_STATES.has(state);
}

/** True when the action would do nothing for this group (menu item disabled). */
export function actionDisabled(group: ProjectGroup, action: GroupAction): boolean {
  if (group.containers.length === 0) return true;
  if (action === "start") return group.containers.every((c) => c.state === "running");
  if (action === "stop") return group.containers.every((c) => isStoppedState(c.state));
  return false;
}

function withContainers(group: ProjectGroup, containers: ContainerSummary[]): ProjectGroup {
  return {
    ...group,
    containers,
    status: aggregateStatus(containers),
    runningCount: containers.filter((c) => c.state === "running").length,
  };
}

/** Optimistically apply a start/stop to one group (restart leaves the state as is). */
export function applyOptimistic(
  groups: ProjectGroup[],
  key: string,
  action: GroupAction,
): ProjectGroup[] {
  if (action === "restart") return groups;
  return groups.map((g) => {
    if (g.key !== key) return g;
    const containers = g.containers.map((c): ContainerSummary => {
      if (action === "start") {
        return c.state === "running" ? c : { ...c, state: "running", health: undefined };
      }
      return isStoppedState(c.state) ? c : { ...c, state: "exited", health: undefined };
    });
    return withContainers(g, containers);
  });
}

/** Short status phrase used in the tile's accessible name. */
export function statusText(group: ProjectGroup): string {
  switch (group.status) {
    case "running":
      return "Running";
    case "stopped":
      return "Stopped";
    case "partial":
      return `${group.runningCount} of ${group.total} running`;
    case "degraded":
      return "Needs attention";
    default:
      return "No containers";
  }
}

/** Selector-safe data-testid suffix (same rule as the projects page). */
export function tileTestId(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, "-");
}

export interface HomeTotals {
  running: number;
  total: number;
  cpuPercent: number;
  memBytes: number;
}

export function homeTotals(groups: ProjectGroup[]): HomeTotals {
  let running = 0;
  let total = 0;
  let cpuPercent = 0;
  let memBytes = 0;
  for (const g of groups) {
    running += g.runningCount;
    total += g.total;
    cpuPercent += g.cpuPercent;
    memBytes += g.memBytes;
  }
  return { running, total, cpuPercent: Math.round(cpuPercent * 10) / 10, memBytes };
}

export interface Share {
  label: string;
  bytes: number;
  /** 0–1 of the whole. */
  fraction: number;
}

/** Memory split by project: the three biggest, the rest folded into "Other". */
export function memoryShares(groups: ProjectGroup[], max = 3): Share[] {
  const using = groups.filter((g) => g.memBytes > 0).sort((a, b) => b.memBytes - a.memBytes);
  const total = using.reduce((n, g) => n + g.memBytes, 0);
  if (total <= 0) return [];
  const top = using.slice(0, max).map((g) => ({ label: g.name, bytes: g.memBytes }));
  const rest = using.slice(max).reduce((n, g) => n + g.memBytes, 0);
  if (rest > 0) top.push({ label: "Other", bytes: rest });
  return top.map((s) => ({ ...s, fraction: s.bytes / total }));
}

const CATEGORY_LABEL: Record<DebloatCategory, string> = {
  danglingImages: "Dangling images",
  unusedImages: "Unused images",
  orphanedVolumes: "Orphaned volumes",
  exitedContainers: "Exited containers",
  buildCache: "Build cache",
};

/** Reclaimable space split by debloat category, biggest first; empty categories dropped. */
export function reclaimShares(plan: DebloatPlan): Share[] {
  const total = plan.totalBytes;
  if (!(total > 0)) return [];
  return (Object.keys(CATEGORY_LABEL) as DebloatCategory[])
    .map((cat) => ({ label: CATEGORY_LABEL[cat], bytes: plan.categories?.[cat]?.bytes ?? 0 }))
    .filter((s) => s.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
    .map((s) => ({ ...s, fraction: s.bytes / total }));
}

/** White opacities for stacked shares (biggest = brightest). */
export const SHARE_OPACITY = [1, 0.62, 0.38, 0.22, 0.14] as const;

export function greetingFor(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}
