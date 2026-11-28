"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import type { NavLink } from "@/lib/nav";

/**
 * Client-side breadcrumb override for the management top bar.
 *
 * `breadcrumbsFor(pathname)` (src/lib/nav.ts) derives a trail from the URL alone, which can't know
 * data-backed titles (a project's display name). Pages call `useBreadcrumbs([...])` to replace the
 * trail while they're mounted; `AppTopbar` reads it with `useBreadcrumbOverride()`.
 *
 * A tiny module store instead of a context so the provider doesn't have to wrap the shell. It's
 * only written from effects (never during render), so the server snapshot is always `null` and
 * SSR can't leak crumbs between requests.
 *
 * @example
 * useBreadcrumbs([
 *   { title: "Projects", href: "/projects" },
 *   { title: project.name, href: `/projects/${project.slug}` },
 *   { title: "Deployments", href: `/projects/${project.slug}/deployments` },
 * ]);
 */

interface Override {
  token: symbol;
  /** Pathname the override was set for; ignored on other paths (covers the frame before unmount). */
  path: string;
  items: NavLink[];
}

let current: Override | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): Override | null {
  return current;
}

function getServerSnapshot(): Override | null {
  return null;
}

/** Replace the top bar breadcrumb trail while the calling component is mounted. Pass null to skip. */
export function useBreadcrumbs(items: readonly NavLink[] | null | undefined): void {
  const pathname = usePathname();
  // Serialised so callers can pass inline arrays without re-running the effect every render.
  const key = items ? JSON.stringify(items.map((i) => [i.title, i.href])) : "";

  useEffect(() => {
    if (!key) return;
    const token = Symbol("breadcrumbs");
    const parsed = (JSON.parse(key) as [string, string][]).map(([title, href]) => ({ title, href }));
    current = { token, path: pathname, items: parsed };
    emit();
    return () => {
      if (current?.token === token) {
        current = null;
        emit();
      }
    };
  }, [key, pathname]);
}

/** The active override for `pathname`, or null (use the URL-derived trail). */
export function useBreadcrumbOverride(pathname: string): NavLink[] | null {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return snapshot && snapshot.path === pathname ? snapshot.items : null;
}
