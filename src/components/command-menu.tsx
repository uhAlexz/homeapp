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
  Containers,
  Debloat,
  Folder,
  Home,
  Info,
  Logout,
  Palette,
  Projects,
  Settings,
  Upload,
  User,
  type IconComponent,
} from "@/components/icons";
import { AppIcon } from "@/components/app-icon";
import { ModuleIcon } from "@/components/module-icon";
import { StatusDot, type StatusDotStatus } from "@/components/status-dot";
import { useSignOut } from "@/components/shell/use-sign-out";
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
  "/debloat": Debloat,
  "/settings": Settings,
  "/settings/appearance": Palette,
  "/settings/account": User,
  "/settings/about": Info,
};

function containerStatus(c: ContainerSummary): StatusDotStatus {
  if (c.state === "restarting" || c.state === "dead" || c.health === "unhealthy") return "degraded";
  if (c.state === "running") return "running";
  if (c.state === "paused") return "partial";
  return "stopped";
}

function projectHref(group: ProjectGroup): string {
  return `/projects?open=${encodeURIComponent(group.key)}`;
}

function containerHref(group: ProjectGroup, container: ContainerSummary): string {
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
  const signOut = useSignOut();
  // null = not loaded yet. Refetched on every open; stale results show meanwhile.
  const [groups, setGroups] = useState<ProjectGroup[] | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch("/api/projects", { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: { groups?: ProjectGroup[] }) => setGroups(data.groups ?? []))
      .catch(() => {
        if (!controller.signal.aborted) setGroups((prev) => prev ?? []);
      });
    return () => controller.abort();
  }, [open]);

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
                  <CommandShortcut className="tracking-normal">Soon</CommandShortcut>
                </CommandItem>
              );
            })}
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup heading="Projects">
            {groups === null ? (
              <div className="px-2 py-1.5 text-sm text-muted-foreground">Loading projects</div>
            ) : groups.length === 0 ? (
              <div className="px-2 py-1.5 text-sm text-muted-foreground">
                No projects yet. Import a compose file to get started.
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
              value="action import-compose"
              keywords={["Import compose file", "docker-compose", "new project"]}
              onSelect={() => go("/projects?new=compose")}
            >
              <Upload aria-hidden="true" />
              <span>Import compose file</span>
            </CommandItem>
            <CommandItem
              value="action new-folder"
              keywords={["New folder", "new project", "group"]}
              onSelect={() => go("/projects?new=folder")}
            >
              <Folder aria-hidden="true" />
              <span>New folder</span>
            </CommandItem>
            <CommandItem
              value="action sign-out"
              keywords={["Sign out", "log out", "logout"]}
              onSelect={() => run(() => void signOut())}
            >
              <Logout aria-hidden="true" />
              <span>Sign out</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
