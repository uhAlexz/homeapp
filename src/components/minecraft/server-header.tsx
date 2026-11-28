"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useBreadcrumbs } from "@/components/shell/breadcrumbs";
import {
  Copy,
  Download,
  Gamepad,
  Layers,
  Memory,
  More,
  Restart,
  Start,
  Stop,
  User,
  Warning,
  type IconComponent,
} from "@/components/icons";
import { ActionTooltip, Spinner } from "@/components/projects/parts";
import { copyText } from "@/components/projects/shared";
import { StatusDot } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiFetch } from "@/lib/api-client";
import type { MinecraftServerStatus } from "@/lib/adapters/minecraft";
import { cn } from "@/lib/utils";
import { MINECRAFT_TABS, useMinecraftServer, type MinecraftTabId } from "./server-context";

type Action = "start" | "stop" | "restart";

const ACTIONS: { action: Action; label: string; icon: IconComponent }[] = [
  { action: "start", label: "Start", icon: Start },
  { action: "stop", label: "Stop", icon: Stop },
  { action: "restart", label: "Restart", icon: Restart },
];

const DOT: Record<MinecraftServerStatus, "running" | "partial" | "degraded" | "stopped"> = {
  running: "running",
  starting: "partial",
  crashed: "degraded",
  stopped: "stopped",
};

const STATUS_LABEL: Record<MinecraftServerStatus, string> = {
  running: "Running",
  starting: "Starting",
  crashed: "Crashed",
  stopped: "Stopped",
};

const BUTTON_H = "h-8 max-md:h-11";
const FADE = "24px";

function disabledReason(action: Action, status: MinecraftServerStatus): string | null {
  if (action === "start" && status !== "stopped") return "The server is already up.";
  if (action !== "start" && status === "stopped") return "The server is stopped.";
  if (action !== "start" && status === "starting") return "The server is still starting.";
  return null;
}

function typeLabel(type: string, edition: string): string {
  if (edition === "bedrock") return "Bedrock";
  return type.charAt(0).toUpperCase() + type.slice(1);
}

function memoryLabel(mb: number): string {
  if (!mb) return "—";
  if (mb >= 1024 && mb % 1024 === 0) return `${mb / 1024} GB`;
  return `${mb} MB`;
}

/** Active tab id from the URL (`/modules/minecraft/<id>/<tab>`; "" = console). */
function activeTabId(pathname: string): MinecraftTabId {
  const segment = pathname.split("/").filter(Boolean)[3] ?? "";
  return MINECRAFT_TABS.find((t) => t.href === `/${segment}`)?.id ?? "console";
}

/** Tab bar — same Dokploy underline style as the project page tabs. */
function MinecraftTabsNav({ activeId, className }: { activeId: MinecraftTabId; className?: string }) {
  const { server } = useMinecraftServer();
  const base = `/modules/minecraft/${server.id}`;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    void Promise.resolve().then(measure);
    return () => observer.disconnect();
  }, []);

  const mask =
    edges.left || edges.right
      ? `linear-gradient(to right, ${edges.left ? "transparent" : "black"}, black ${FADE}, black calc(100% - ${FADE}), ${edges.right ? "transparent" : "black"})`
      : undefined;

  return (
    <nav aria-label="Server sections" className={cn("-mx-4 md:-mx-6", className)}>
      <div
        ref={scrollRef}
        className="flex overflow-x-auto px-2.5 [scrollbar-width:none] md:px-4.5 [&::-webkit-scrollbar]:hidden"
        style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
      >
        {MINECRAFT_TABS.map((tab) => {
          const active = tab.id === activeId;
          return (
            <Link
              key={tab.id}
              href={`${base}${tab.href}`}
              aria-current={active ? "page" : undefined}
              data-testid={`mc-tab-${tab.id}`}
              className={cn(
                "group relative flex shrink-0 items-center px-1.5 py-2.5 text-sm whitespace-nowrap outline-none max-md:min-h-11",
                "text-muted-foreground transition-colors duration-150 ease-standard hover:text-foreground motion-reduce:transition-none",
                "after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-transparent",
                "aria-[current=page]:text-foreground aria-[current=page]:after:bg-foreground",
              )}
            >
              <span className="rounded-md px-1.5 py-0.5 group-hover:bg-muted/60 group-focus-visible:ring-2 group-focus-visible:ring-ring/60">
                {tab.title}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/**
 * Dokploy-style server header: icon, name, status line, action buttons
 * (Start / Stop / Restart), a More menu, then the tab bar. Sets the top bar
 * breadcrumbs for every server-page route.
 */
export function MinecraftServerHeader() {
  const { server, stale, refresh } = useMinecraftServer();
  const pathname = usePathname();
  const router = useRouter();
  const tabId = activeTabId(pathname);
  const tab = MINECRAFT_TABS.find((t) => t.id === tabId);
  const [pending, setPending] = useState<Action | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const busy = pending !== null;
  const base = `/modules/minecraft/${server.id}`;

  useBreadcrumbs([
    { title: "Minecraft", href: "/modules/minecraft" },
    { title: server.name, href: base },
    ...(tab && tab.id !== "console" ? [{ title: tab.title, href: `${base}${tab.href}` }] : []),
  ]);

  async function run(action: Action) {
    if (busy) return;
    setPending(action);
    const out = await apiFetch(`/api/minecraft/servers/${server.id}/${action}`, { method: "POST" });
    setPending(null);
    if (!out.ok) {
      toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    void refresh();
  }

  async function backup() {
    if (backingUp) return;
    setBackingUp(true);
    const out = await apiFetch(`/api/minecraft/servers/${server.id}/backup`, { method: "POST" });
    setBackingUp(false);
    if (!out.ok) {
      toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    toast.success(`Backing up ${server.name}`);
    if (tabId !== "backups") router.push(`${base}/backups`);
  }

  async function copyId() {
    if (await copyText(server.id)) toast.success("Copied server ID");
    else toast.error("Couldn't copy the server ID.");
  }

  async function retry() {
    setRetrying(true);
    await refresh();
    setRetrying(false);
  }

  return (
    <>
      <header className="border-b border-border px-4 pt-5 md:px-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            <span
              aria-hidden
              className={cn(
                "flex size-11 shrink-0 items-center justify-center rounded-[22%] border border-border bg-muted",
                server.status === "stopped" && "opacity-50",
              )}
            >
              <Gamepad size={22} aria-hidden />
            </span>
            <div className="min-w-0 space-y-1">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate text-xl font-semibold tracking-tight" title={server.name}>
                  {server.name}
                </h1>
                <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                  {server.edition === "bedrock" ? "Bedrock" : "Java"}
                </Badge>
              </div>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <span className="inline-flex items-center gap-1.5" data-testid="mc-server-status">
                  <StatusDot status={DOT[server.status]} label={STATUS_LABEL[server.status]} className="size-2" />
                  {STATUS_LABEL[server.status]}
                </span>
                <span>
                  {typeLabel(server.type, server.edition)} {server.version}
                </span>
                <span className="tabular-nums" title="Game port">
                  :{server.port}
                </span>
                <span className="inline-flex items-center gap-1 tabular-nums" title="Players online">
                  <User size={12} aria-hidden />
                  <span className="sr-only">Players </span>
                  {server.players.online}/{server.players.max}
                </span>
                {server.edition === "java" ? (
                  <span className="inline-flex items-center gap-1 tabular-nums" title="Memory limit">
                    <Memory size={12} aria-hidden />
                    <span className="sr-only">Memory </span>
                    {memoryLabel(server.memoryMb)}
                  </span>
                ) : null}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ACTIONS.map(({ action, label, icon: Icon }) => {
              const reason = disabledReason(action, server.status);
              return (
                <ActionTooltip key={action} reason={busy ? null : reason}>
                  {(describedBy) => (
                    <Button
                      variant="outline"
                      className={cn(BUTTON_H, "gap-1.5 px-3 active:scale-[0.97]")}
                      aria-describedby={describedBy}
                      disabled={busy || reason !== null}
                      onClick={() => void run(action)}
                      data-testid={`mc-header-action-${action}`}
                    >
                      {pending === action ? <Spinner /> : <Icon size={14} aria-hidden />}
                      {label}
                    </Button>
                  )}
                </ActionTooltip>
              );
            })}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="size-8 max-md:size-11"
                  aria-label={`More actions for ${server.name}`}
                  data-testid="mc-header-action-more"
                >
                  <More size={16} aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onSelect={() => void backup()} disabled={backingUp}>
                  <Download size={16} aria-hidden />
                  {backingUp ? "Backing up…" : "Back up now"}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void copyId()}>
                  <Copy size={16} aria-hidden />
                  Copy server ID
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/projects/minecraft">
                    <Layers size={16} aria-hidden />
                    Open in projects
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <MinecraftTabsNav activeId={tabId} className="mt-4" />
      </header>

      {stale ? (
        <div
          role="status"
          data-testid="mc-server-stale"
          className="mx-4 mt-4 flex items-center gap-2.5 rounded-lg border border-border bg-card py-1.5 pr-1.5 pl-3 text-sm text-muted-foreground md:mx-6"
        >
          <Warning size={16} aria-hidden className="shrink-0 text-status-warning" />
          <span className="min-w-0 flex-1">Couldn&apos;t refresh this server. Showing the last known state.</span>
          <Button variant="ghost" size="sm" className="h-8 shrink-0 gap-1.5 max-md:h-11" disabled={retrying} onClick={() => void retry()}>
            {retrying ? <Spinner /> : null}
            Retry
          </Button>
        </div>
      ) : null}
    </>
  );
}
