import { toast } from "sonner";
import { Restart, Start, Stop, type IconComponent } from "@/components/icons";
import type { StatusDotStatus } from "@/components/status-dot";
import { apiFetch, type ApiResult } from "@/lib/api-client";
import type { ContainerState, ContainerSummary, ProjectGroup } from "@/lib/docker/types";

// ---------------------------------------------------------------------------
// Fetch helpers (all requests go through the shared apiFetch: 401 → /login)
// ---------------------------------------------------------------------------

export { apiFetch, OFFLINE_MESSAGE } from "@/lib/api-client";
export type { ApiResult } from "@/lib/api-client";

/**
 * Toast a failed request. Skips 401s: apiFetch already toasts "session expired" and
 * redirects to /login. `prefix` says what failed ("Couldn't delete Media.").
 */
export function toastFailure(out: Extract<ApiResult<unknown>, { ok: false }>, prefix?: string): void {
  if (out.status === 401) return;
  toast.error(prefix ? `${prefix} ${out.error}` : out.error);
}

// ---------------------------------------------------------------------------
// Unsaved changes (env editor, settings form, folder assignment)
// ---------------------------------------------------------------------------

/** Which form in the detail sheet holds unsaved edits. One tab is mounted at a time. */
export type DirtySource = "environment" | "settings" | "containers";

export function discardMessage(source: DirtySource, projectName: string): string {
  switch (source) {
    case "environment":
      return `Your edits to the environment of ${projectName} haven't been saved.`;
    case "settings":
      return `Your changes to the settings of ${projectName} haven't been saved.`;
    default:
      return `Your container selection for ${projectName} hasn't been saved.`;
  }
}

// ---------------------------------------------------------------------------
// Container actions
// ---------------------------------------------------------------------------

export type ContainerAction = "start" | "stop" | "restart";

export const CONTAINER_ACTIONS: readonly ContainerAction[] = ["start", "stop", "restart"];

export const ACTION_LABEL: Record<ContainerAction, string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
};

export const ACTION_DONE: Record<ContainerAction, string> = {
  start: "Started",
  stop: "Stopped",
  restart: "Restarted",
};

export const ACTION_ICON: Record<ContainerAction, IconComponent> = {
  start: Start,
  stop: Stop,
  restart: Restart,
};

export function isStoppedState(state: ContainerState): boolean {
  return state === "exited" || state === "created" || state === "dead";
}

/**
 * Why an action button is disabled, or null when it's usable. `scope` picks the wording:
 * a whole project/group ("All containers are already running") or a single container.
 */
export function disabledReason(
  action: ContainerAction,
  containers: readonly Pick<ContainerSummary, "state">[],
  scope: "group" | "container" = "group",
): string | null {
  if (containers.length === 0) return "No containers in this project";
  if (action === "start" && containers.every((c) => c.state === "running")) {
    return scope === "group" ? "All containers are already running" : "Already running";
  }
  if (action === "stop" && containers.every((c) => isStoppedState(c.state))) {
    return scope === "group" ? "Nothing is running" : "Not running";
  }
  return null;
}

/** True when the action would be a no-op for every container (or there are none). */
export function actionDisabled(
  action: ContainerAction,
  containers: readonly Pick<ContainerSummary, "state">[],
): boolean {
  return disabledReason(action, containers) !== null;
}

/** Mirrors ContainerActionResult in src/lib/projects/service.ts. */
interface ActionResult {
  id: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

function sentence(text: string): string {
  const t = text.trim().replace(/[.\s]+$/, "");
  return t ? `${t}.` : "Docker request failed.";
}

function describeFailures(failures: ActionResult[], nameOf: (id: string) => string): string {
  const first = failures[0];
  const firstError = sentence(first.error ?? "");
  if (failures.length === 1) return `${nameOf(first.id)} failed: ${firstError}`;
  const names = failures.slice(0, 2).map((f) => nameOf(f.id));
  const rest = failures.length - names.length;
  const who = rest > 0 ? `${names.join(", ")} and ${rest} more` : names.join(" and ");
  const sameError = failures.every((f) => (f.error ?? "") === (first.error ?? ""));
  return sameError ? `${who} failed: ${firstError}` : `${who} failed. First error: ${firstError}`;
}

const FAILURE_TOAST_MS = 10_000;

/**
 * POST /api/containers/actions and toast the outcome from the per-container results:
 * - everything that needed doing worked → "Started Media"
 * - some failed → "Started 3 of 4 in Immich. immich-machine-learning failed: …"
 * - all failed → error toast "Couldn't start Immich. …"
 * Skipped no-ops (already running/stopped) count as neither success nor failure.
 * Returns true when the request itself went through (so the caller should refresh).
 */
export async function runContainerAction(
  action: ContainerAction,
  containers: readonly Pick<ContainerSummary, "id" | "name">[],
  subject: string,
): Promise<boolean> {
  if (containers.length === 0) return false;
  const verb = ACTION_LABEL[action].toLowerCase();
  const out = await apiFetch<{ results: ActionResult[] }>("/api/containers/actions", {
    json: { action, ids: containers.map((c) => c.id) },
  });
  if (!out.ok) {
    toastFailure(out, `Couldn't ${verb} ${subject}.`);
    return false;
  }

  const names = new Map<string, string>();
  for (const c of containers) {
    names.set(c.id, c.name);
    names.set(c.name, c.name);
  }
  const nameOf = (id: string) => names.get(id) ?? id.slice(0, 12);

  const results = out.data?.results ?? [];
  const attempted = results.filter((r) => !r.skipped);
  const failures = attempted.filter((r) => !r.ok);
  const succeeded = attempted.length - failures.length;

  if (failures.length === 0) {
    toast.success(`${ACTION_DONE[action]} ${subject}`);
  } else if (succeeded > 0) {
    toast.warning(
      `${ACTION_DONE[action]} ${succeeded} of ${attempted.length} in ${subject}. ${describeFailures(failures, nameOf)}`,
      { duration: FAILURE_TOAST_MS },
    );
  } else if (attempted.length === 1) {
    toast.error(`Couldn't ${verb} ${nameOf(failures[0].id)}: ${sentence(failures[0].error ?? "")}`, {
      duration: FAILURE_TOAST_MS,
    });
  } else {
    toast.error(`Couldn't ${verb} ${subject}. ${describeFailures(failures, nameOf)}`, {
      duration: FAILURE_TOAST_MS,
    });
  }
  return true;
}

// ---------------------------------------------------------------------------
// Labels / status
// ---------------------------------------------------------------------------

export function containerStatus(c: ContainerSummary): StatusDotStatus {
  if (c.state === "running") return c.health === "unhealthy" ? "degraded" : "running";
  if (c.state === "restarting" || c.state === "dead" || c.health === "unhealthy") return "degraded";
  return "stopped";
}

const STATE_LABEL: Record<ContainerState, string> = {
  running: "Running",
  exited: "Exited",
  created: "Created",
  paused: "Paused",
  restarting: "Restarting",
  dead: "Dead",
  removing: "Removing",
};

export function containerStateLabel(c: ContainerSummary): string {
  const base = STATE_LABEL[c.state] ?? c.state;
  if (c.health === "unhealthy") return `${base}, unhealthy`;
  if (c.health === "starting") return `${base}, starting`;
  return base;
}

export function kindLabel(kind: ProjectGroup["kind"]): string {
  switch (kind) {
    case "compose":
      return "Compose";
    case "folder":
      return "Folder";
    case "auto":
      return "Detected";
    default:
      return "Ungrouped";
  }
}

/**
 * Per-container stats are optional: ContainerSummary doesn't carry them today, but the
 * table renders CPU/Memory columns as soon as the API adds `cpuPercent` / `memBytes`.
 */
export function containerStats(c: ContainerSummary): { cpu?: number; mem?: number } {
  const x = c as ContainerSummary & { cpuPercent?: unknown; memBytes?: unknown };
  return {
    cpu: typeof x.cpuPercent === "number" ? x.cpuPercent : undefined,
    mem: typeof x.memBytes === "number" ? x.memBytes : undefined,
  };
}

/** Stored project description (null for auto/ungrouped groups or when unset). */
export function groupDescription(g: ProjectGroup): string | null {
  return g.description ?? null;
}

// ---------------------------------------------------------------------------
// Detail sheet tabs + URL
// ---------------------------------------------------------------------------

export type DetailTab = "containers" | "logs" | "environment" | "settings";

export const DETAIL_TABS: readonly DetailTab[] = ["containers", "logs", "environment", "settings"];

export function parseTab(value: string | null): DetailTab {
  return DETAIL_TABS.includes(value as DetailTab) ? (value as DetailTab) : "containers";
}

/**
 * Update /projects search params without a server round trip. Next.js (14.1+) syncs native
 * history.pushState/replaceState with useSearchParams, so the UI re-renders from the URL.
 */
export function writeSearchParams(
  mutate: (params: URLSearchParams) => void,
  mode: "push" | "replace" = "replace",
): void {
  const params = new URLSearchParams(window.location.search);
  mutate(params);
  const qs = params.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
  if (mode === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

// ---------------------------------------------------------------------------
// Clipboard (works over plain http on a LAN, where navigator.clipboard is missing)
// ---------------------------------------------------------------------------

export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const el = document.createElement("textarea");
    el.value = value;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
