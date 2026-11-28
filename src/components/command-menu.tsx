"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  CommandDialog,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Apps,
  Containers,
  Debloat,
  Home,
  Info,
  Logout,
  Palette,
  Plug,
  Plus,
  Projects,
  Restart,
  Settings,
  Upload,
  User,
  type IconComponent,
} from "@/components/icons";
import { AppIcon } from "@/components/app-icon";
import { ModuleIcon } from "@/components/module-icon";
import { StatusDot, type StatusDotStatus } from "@/components/status-dot";
import { useSignOut } from "@/components/shell/use-sign-out";
import { apiFetch } from "@/lib/api-client";
import { HOME_NAV, MODULE_NAV, SETTINGS_NAV } from "@/lib/nav";
import { modules } from "@/lib/adapters/registry";
import type { ContainerSummary, ProjectGroup } from "@/lib/docker/types";

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface CommandMenuApi {
  open: () => void;
}

const NOOP_API: CommandMenuApi = { open: () => {} };

const CommandMenuContext = createContext<CommandMenuApi | null>(null);

/** Opens the global command menu. Safe outside the provider (no-op). */
export function useCommandMenu(): CommandMenuApi {
  return useContext(CommandMenuContext) ?? NOOP_API;
}

/** Mounts the ⌘K / Ctrl+K command menu and exposes `useCommandMenu().open()` to descendants. */
export function CommandMenuProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.key === "k" || event.key === "K") && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const api = useMemo<CommandMenuApi>(() => ({ open: () => setOpen(true) }), []);

  return (
    <CommandMenuContext.Provider value={api}>
      {children}
      <CommandMenu open={open} onOpenChange={setOpen} />
    </CommandMenuContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

const PAGE_ICONS: Record<string, IconComponent> = {
  "/": Home,
  "/projects": Projects,
  "/templates": Apps,
  "/debloat": Debloat,
  "/settings": Settings,
  "/settings/appearance": Palette,
  "/settings/integrations": Plug,
  "/settings/account": User,
  "/settings/about": Info,
};

function containerStatus(c: ContainerSummary): StatusDotStatus {
  if (c.state === "restarting" || c.state === "dead" || c.health === "unhealthy") return "degraded";
  if (c.state === "running") return "running";
  if (c.state === "paused") return "partial";
  return "stopped";
}

/** Registered projects → their page; detected/ungrouped groups → the list's sheet. */
function projectHref(group: ProjectGroup): string {
  if (group.slug) return `/projects/${encodeURIComponent(group.slug)}`;
  return `/projects?open=${encodeURIComponent(group.key)}`;
}

function containerHref(group: ProjectGroup, container: ContainerSummary): string {
  if (group.slug) {
    return `/projects/${encodeURIComponent(group.slug)}/logs?container=${encodeURIComponent(container.id)}`;
  }
  return `/projects?open=${encodeURIComponent(group.key)}&tab=logs&container=${encodeURIComponent(container.id)}`;
}

function CommandMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { signOut, pending: signingOut } = useSignOut();
  // null = never loaded. Refetched on every open; the last good results show meanwhile.
  const [groups, setGroups] = useState<ProjectGroup[] | null>(null);
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading");
  // Bumped by "Try again" to re-run the fetch effect.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    // Via .then so setState never runs synchronously in the effect body.
    void Promise.resolve()
      .then(() => {
        setStatus("loading");
        return apiFetch<{ groups?: ProjectGroup[] }>("/api/projects", { signal: controller.signal });
      })
      .then((out) => {
        if (controller.signal.aborted) return;
        const list = out.ok ? out.data?.groups : undefined;
        if (Array.isArray(list)) {
          setGroups(list);
          setStatus("ready");
        } else if (out.status !== 401) {
          // 401 already redirects to /login; anything else keeps the last good results.
          setStatus("error");
        }
      });
    return () => controller.abort();
  }, [open, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const run = useCallback(
    (action: () => void) => {
      onOpenChange(false);
      action();
    },
    [onOpenChange],
  );

  const go = useCallback((href: string) => run(() => router.push(href)), [run, router]);

  const containers = useMemo(
    () => (groups ?? []).flatMap((group) => group.containers.map((container) => ({ group, container }))),
    [groups],
  );

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search"
      description="Search pages, projects and containers, or run an action."
    >
      <Command data-testid="command-menu">
        <CommandInput placeholder="Search pages, projects and containers" />
        <CommandList className="max-h-[min(420px,60dvh)]">
          <CommandEmpty>No results. Try a project or container name.</CommandEmpty>

          <CommandGroup heading="Pages">
            {HOME_NAV.map((link) => {
              const Icon = PAGE_ICONS[link.href] ?? Home;
              return (
                <CommandItem
                  key={link.href}
                  value={`page ${link.href}`}
                  keywords={[link.title]}
                  onSelect={() => go(link.href)}
                >
                  <Icon aria-hidden="true" />
                  <span>{link.title}</span>
                </CommandItem>
              );
            })}
            {SETTINGS_NAV.map((link) => {
              const Icon = PAGE_ICONS[link.href] ?? Settings;
              return (
                <CommandItem
                  key={link.href}
                  value={`page ${link.href}`}
                  keywords={[link.title, "Settings"]}
                  onSelect={() => go(link.href)}
                >
                  <Icon aria-hidden="true" />
                  <span>{link.title}</span>
                  <CommandShortcut className="tracking-normal">Settings</CommandShortcut>
                </CommandItem>
              );
            })}
            {MODULE_NAV.map((link, i) => {
              const mod = modules[i];
              return (
                <CommandItem
                  key={link.href}
                  value={`page ${link.href}`}
                  keywords={[link.title, "Modules", mod?.description ?? ""]}
                  onSelect={() => go(link.href)}
                >
                  {mod ? <ModuleIcon icon={mod.icon} /> : null}
                  <span>{link.title}</span>
                  {link.status === "coming-soon" ? (
                    <CommandShortcut className="tracking-normal">Soon</CommandShortcut>
                  ) : null}
                </CommandItem>
              );
            })}
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup heading="Projects">
            {groups === null && status === "error" ? (
              <>
                <div role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
                  Couldn&apos;t load projects. Check your connection and try again.
                </div>
                <CommandItem
                  value="action retry-projects"
                  keywords={["Try again", "Retry", "Reload projects"]}
                  onSelect={retry}
                  data-testid="command-projects-retry"
                >
                  <Restart aria-hidden="true" />
                  <span>Try again</span>
                </CommandItem>
              </>
            ) : groups === null ? (
              <div role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
                Loading projects…
              </div>
            ) : groups.length === 0 ? (
              <div className="px-2 py-1.5 text-sm text-muted-foreground">
                No projects yet. Create one to get started.
              </div>
            ) : (
              groups.map((group) => (
                <CommandItem
                  key={group.key}
                  value={`project ${group.key}`}
                  keywords={[group.name, group.composeProject ?? ""]}
                  onSelect={() => go(projectHref(group))}
                  data-testid={`command-project-${group.key}`}
                >
                  <AppIcon size="sm" group={group} />
                  <span className="truncate">{group.name}</span>
                  <CommandShortcut className="flex items-center gap-2 tracking-normal tabular-nums">
                    {group.total > 0 ? `${group.runningCount} of ${group.total} running` : "Empty"}
                    <StatusDot status={group.status} />
                  </CommandShortcut>
                </CommandItem>
              ))
            )}
            {groups !== null && status === "error" ? (
              <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                <span>Results may be out of date.</span>
                <button
                  type="button"
                  onClick={retry}
                  className="rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Try again
                </button>
              </div>
            ) : null}
          </CommandGroup>

          {containers.length > 0 ? (
            <>
              <CommandSeparator />
              <CommandGroup heading="Containers">
                {containers.map(({ group, container }) => (
                  <CommandItem
                    key={`${group.key}/${container.id}`}
                    value={`container ${container.id}`}
                    keywords={[container.name, container.image, group.name]}
                    onSelect={() => go(containerHref(group, container))}
                  >
                    <Containers aria-hidden="true" />
                    <span className="truncate">{container.name}</span>
                    <CommandShortcut className="flex min-w-0 items-center gap-2 tracking-normal">
                      <span className="truncate">{group.name}</span>
                      <StatusDot status={containerStatus(container)} />
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            </>
          ) : null}

          <CommandSeparator />

          <CommandGroup heading="Actions">
            <CommandItem value="action cleanup" keywords={["Clean up disk", "Debloat", "prune"]} onSelect={() => go("/debloat")}>
              <Debloat aria-hidden="true" />
              <span>Clean up disk</span>
            </CommandItem>
            <CommandItem
              value="action new-project"
              keywords={["New project", "create", "deploy", "compose", "folder"]}
              onSelect={() => go("/projects/new")}
            >
              <Plus aria-hidden="true" />
              <span>New project</span>
            </CommandItem>
            <CommandItem
              value="action import-compose"
              keywords={["Import compose file", "docker-compose", "existing"]}
              onSelect={() => go("/projects?new=compose")}
            >
              <Upload aria-hidden="true" />
              <span>Import compose file</span>
            </CommandItem>
            <CommandItem
              value="action browse-templates"
              keywords={["Templates", "apps", "catalog", "install"]}
              onSelect={() => go("/templates")}
            >
              <Apps aria-hidden="true" />
              <span>Browse templates</span>
            </CommandItem>
            <CommandItem
              value="action sign-out"
              keywords={["Sign out", "log out", "logout"]}
              // Stays open while signing out so the pending state is visible; a failure toasts and keeps it open.
              onSelect={() => void signOut()}
              disabled={signingOut}
              aria-busy={signingOut || undefined}
            >
              <Logout aria-hidden="true" />
              <span>{signingOut ? "Signing out…" : "Sign out"}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
