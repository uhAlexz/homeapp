"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type MouseEvent } from "react";
import { toast } from "sonner";
import {
  Gamepad,
  Memory,
  Restart,
  Start,
  Stop,
  User,
} from "@/components/icons";
import { ActionTooltip, Spinner } from "@/components/projects/parts";
import { testIdFor } from "@/components/projects/testid";
import { StatusDot } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-client";
import type { MinecraftServer, MinecraftServerStatus } from "@/lib/adapters/minecraft";
import { cn } from "@/lib/utils";

type Action = "start" | "stop" | "restart";

const ACTIONS: { action: Action; label: string; icon: typeof Start }[] = [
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

/** Why an action is unavailable (null = available). */
function actionDisabledReason(action: Action, status: MinecraftServerStatus): string | null {
  if (action === "start" && status !== "stopped") return "The server is already up.";
  if (action !== "start" && status === "stopped") return "The server is stopped.";
  if (action !== "start" && status === "starting") return "The server is still starting.";
  return null;
}

function typeLabel(server: MinecraftServer): string {
  if (server.edition === "bedrock") return "Bedrock";
  return server.type.charAt(0).toUpperCase() + server.type.slice(1);
}

function memoryLabel(mb: number): string {
  if (!mb) return "—";
  if (mb >= 1024 && mb % 1024 === 0) return `${mb / 1024} GB`;
  return `${mb} MB`;
}

/** Clicks from buttons, links or portalled content must not open the server page. */
function isCardBackgroundClick(e: MouseEvent<HTMLElement>): boolean {
  const target = e.target;
  if (!(target instanceof Element)) return false;
  if (!e.currentTarget.contains(target)) return false; // portalled menu content
  return !target.closest("button, a, input, [role=menuitem], [data-card-actions]");
}

export function MinecraftServerCard({
  server,
  onChanged,
}: {
  server: MinecraftServer;
  onChanged: () => void;
}) {
  const [pending, setPending] = useState<Action | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const busy = pending !== null;
  const router = useRouter();
  const href = `/modules/minecraft/${server.id}`;

  async function run(action: Action) {
    if (pending) return;
    setPending(action);
    const out = await apiFetch(`/api/minecraft/servers/${server.id}/${action}`, { method: "POST" });
    setPending(null);
    if (!out.ok) {
      toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    onChanged();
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
  }

  return (
    <article
      data-testid={`mc-card-${testIdFor(server.name)}`}
      aria-busy={busy || undefined}
      onClick={(e) => {
        if (isCardBackgroundClick(e)) router.push(href);
      }}
      className="group/card relative flex min-w-0 cursor-pointer flex-col rounded-xl border border-border bg-card p-4 transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-accent/40 motion-reduce:transition-none"
    >
      <StatusDot
        status={DOT[server.status]}
        label={STATUS_LABEL[server.status]}
        className="absolute -top-1 -right-1 ring-4 ring-card"
      />

      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-[22%] border border-border bg-muted",
            server.status === "stopped" && "opacity-50",
          )}
        >
          <Gamepad size={18} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-medium text-foreground" title={server.name}>
              <Link href={href} className="rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
                {server.name}
              </Link>
            </h2>
            <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
              {server.edition === "bedrock" ? "Bedrock" : "Java"}
            </Badge>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span>
              {typeLabel(server)} {server.version}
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

      <div
        data-card-actions
        className="mt-3 flex items-center gap-0.5 border-t border-border pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        {ACTIONS.map(({ action, label, icon: Icon }) => {
          const reason = actionDisabledReason(action, server.status);
          return (
            <ActionTooltip key={action} label={label} reason={busy ? null : reason}>
              {(describedBy) => (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${label} ${server.name}`}
                  aria-describedby={describedBy}
                  data-testid={`mc-action-${action}-${testIdFor(server.name)}`}
                  className="size-8 text-muted-foreground hover:text-foreground active:scale-[0.97] max-md:size-11"
                  disabled={busy || reason !== null}
                  onClick={() => void run(action)}
                >
                  {pending === action ? <Spinner /> : <Icon size={16} aria-hidden />}
                </Button>
              )}
            </ActionTooltip>
          );
        })}

        <div className="ml-auto flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-[13px] active:scale-[0.97] max-md:h-11"
            disabled={backingUp}
            onClick={() => void backup()}
          >
            {backingUp ? <Spinner /> : null}
            Backup
          </Button>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-[13px] active:scale-[0.97] max-md:h-11"
          >
            <Link href={href}>Details</Link>
          </Button>
        </div>
      </div>
    </article>
  );
}
