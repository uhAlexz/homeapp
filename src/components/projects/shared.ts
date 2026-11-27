import { toast } from "sonner";
import { Restart, Start, Stop, type IconComponent } from "@/components/icons";
import type { StatusDotStatus } from "@/components/status-dot";
import type { ContainerState, ContainerSummary, ProjectGroup } from "@/lib/docker/types";

// ---------------------------------------------------------------------------
// Fetch helper
// ---------------------------------------------------------------------------

export type Outcome<T> = { ok: true; data: T } | { ok: false; error: string };

export const OFFLINE_MESSAGE = "Couldn't reach Home. Check your connection and try again.";

/** JSON fetch that never throws: server `{ error }` bodies become `{ ok: false, error }`. */
export async function api<T>(url: string, init?: RequestInit): Promise<Outcome<T>> {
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
    return { ok: false, error: OFFLINE_MESSAGE };
  }
}

export function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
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

/** True when the action would be a no-op for every container (or there are none). */
export function actionDisabled(
  action: ContainerAction,
  containers: readonly Pick<ContainerSummary, "state">[],
): boolean {
  if (containers.length === 0) return true;
  if (action === "start") return containers.every((c) => c.state === "running");
  if (action === "stop") return containers.every((c) => isStoppedState(c.state));
  return false;
}

/**
 * POST /api/containers/actions and toast the outcome ("Started Media", "Stopped Media, 1 failed").
 * Returns true when the request itself succeeded.
 */
export async function runContainerAction(
  action: ContainerAction,
  ids: string[],
  subject: string,
): Promise<boolean> {
  if (ids.length === 0) return false;
  const out = await api<{ results: { ok: boolean; error?: string }[] }>(
    "/api/containers/actions",
    jsonInit("POST", { action, ids }),
  );
  if (!out.ok) {
    toast.error(out.error);
    return false;
  }
  const failed = out.data.results.filter((r) => !r.ok).length;
  if (failed === 0) toast.success(`${ACTION_DONE[action]} ${subject}`);
  else toast.warning(`${ACTION_DONE[action]} ${subject}, ${failed} failed`);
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
