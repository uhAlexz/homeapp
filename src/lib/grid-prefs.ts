import { z } from "zod";
import type { ProjectGroup } from "./docker/types";

/**
 * Home app-grid preferences, stored as JSON in instance_settings.grid_prefs.
 * Every key is optional: a PATCH may carry just one of them, and a stored value
 * that fails validation falls back to the defaults per key.
 */
export const gridPrefsSchema = z
  .strictObject({
    /** Group keys (project id, "auto:<label>" or "ungrouped") in the user's tile order. */
    order: z.array(z.string().min(1).max(200)).max(500),
    /** "mono" renders app logos in monochrome. */
    tint: z.enum(["color", "mono"]),
    iconSize: z.enum(["sm", "md", "lg"]),
    /** Click opens the app's own URL (domain or published port) instead of the project page. */
    openApp: z.boolean(),
    /** Reserved: which header widgets are shown. */
    widgets: z.array(z.string().min(1).max(64)).max(32),
  })
  .partial();

export type GridPrefs = z.infer<typeof gridPrefsSchema>;
export type GridIconSize = NonNullable<GridPrefs["iconSize"]>;
export type GridTint = NonNullable<GridPrefs["tint"]>;

export const GRID_ICON_SIZES = ["sm", "md", "lg"] as const;

/** Parse the raw JSON column; anything unexpected degrades to defaults ({}). */
export function parseGridPrefs(raw: unknown): GridPrefs {
  const parsed = gridPrefsSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

/**
 * Order `groups` by the saved key order. Groups whose key is not listed keep their
 * relative order at the end; saved keys that no longer exist are skipped.
 */
export function applyGridOrder<T extends { key: string }>(
  groups: T[],
  order: string[] | undefined,
): T[] {
  if (!order || order.length === 0) return groups;
  const rank = new Map(order.map((key, i) => [key, i]));
  const pinned: { i: number; g: T }[] = [];
  const rest: T[] = [];
  for (const g of groups) {
    const i = rank.get(g.key);
    if (i === undefined) rest.push(g);
    else pinned.push({ i, g });
  }
  pinned.sort((a, b) => a.i - b.i);
  return [...pinned.map((p) => p.g), ...rest];
}

/** Move `from` to `to` in a copy of `keys`. */
export function moveKey(keys: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= keys.length || to >= keys.length) return keys;
  const next = [...keys];
  const [k] = next.splice(from, 1);
  next.splice(to, 0, k);
  return next;
}

function httpUrl(host: string, port: number, path?: string | null): string {
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}${path ?? ""}`;
}

/**
 * The app's own URL, for "open the app" behaviour:
 * 1. first active domain (https for cloudflare/tailscale, http://host:port for host ports)
 * 2. else the first published tcp port on a running container
 * `hostname` is the browser's window.location.hostname ("" before hydration).
 */
export function appUrlFor(
  group: Pick<ProjectGroup, "containers" | "domains">,
  hostname: string,
): string | null {
  const host = hostname || "localhost";
  for (const d of group.domains ?? []) {
    if (d.status !== "active") continue;
    if (d.provider === "cloudflare" || d.provider === "tailscale") {
      if (d.hostname) return `https://${d.hostname}${d.path ?? ""}`;
    } else if (d.hostPort) {
      return httpUrl(host, d.hostPort, d.path);
    }
  }
  for (const c of group.containers) {
    if (c.state !== "running") continue;
    const port = (c.ports ?? []).find((p) => p.publicPort && p.type === "tcp")?.publicPort;
    if (port) return httpUrl(host, port);
  }
  return null;
}
