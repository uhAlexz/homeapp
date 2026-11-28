"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronDown,
  Gamepad,
  Memory,
  Restart,
  Start,
  Stop,
  Terminal,
  User,
} from "@/components/icons";
import { ActionTooltip, Spinner } from "@/components/projects/parts";
import { testIdFor } from "@/components/projects/testid";
import { StatusDot } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api-client";
import type { MinecraftServer, MinecraftServerStatus, Player } from "@/lib/adapters/minecraft";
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

interface ConsoleLine {
  kind: "cmd" | "out" | "err" | "sys";
  text: string;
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
  const [expanded, setExpanded] = useState(false);
  const [players, setPlayers] = useState<Player[] | null>(null);
  const [lines, setLines] = useState<ConsoleLine[]>([
    { kind: "sys", text: "Console ready — commands run over rcon." },
  ]);
  const [command, setCommand] = useState("");
  const [sending, setSending] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const busy = pending !== null;

  // Players load when the console opens and refresh as the status changes.
  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    void apiFetch<{ players: Player[] }>(`/api/minecraft/servers/${server.id}/players`).then((out) => {
      if (!cancelled && out.ok) setPlayers(out.data.players);
    });
    return () => {
      cancelled = true;
    };
  }, [expanded, server.id, server.status, server.players.online]);

  // Keep the log pinned to the bottom as lines arrive.
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines, expanded]);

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

  async function send() {
    const cmd = command.trim();
    if (!cmd || sending) return;
    setSending(true);
    setLines((prev) => [...prev, { kind: "cmd", text: `> ${cmd}` }]);
    const out = await apiFetch<{ output: string }>(`/api/minecraft/servers/${server.id}/command`, {
      json: { command: cmd },
    });
    setSending(false);
    if (!out.ok) {
      setLines((prev) => [...prev, { kind: "err", text: out.error }]);
      return;
    }
    setCommand("");
    const output = out.data.output.trimEnd();
    setLines((prev) => [
      ...prev,
      ...(output ? output.split("\n").map((text) => ({ kind: "out" as const, text })) : [{ kind: "out" as const, text: "(no output)" }]),
    ]);
    if (cmd.toLowerCase() === "stop") onChanged();
  }

  return (
    <article
      data-testid={`mc-card-${testIdFor(server.name)}`}
      aria-busy={busy || undefined}
      className="relative flex min-w-0 flex-col rounded-xl border border-border bg-card p-4"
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
              {server.name}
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

      <div className="mt-3 flex items-center gap-0.5 border-t border-border pt-3">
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
            variant="ghost"
            size="sm"
            className="h-8 gap-1 px-2.5 text-[13px] active:scale-[0.97] max-md:h-11"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <Terminal size={14} aria-hidden />
            Console
            <ChevronDown
              size={14}
              aria-hidden
              className={cn("transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none", expanded && "rotate-180")}
            />
          </Button>
        </div>
      </div>

      {expanded ? (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          <div
            ref={logRef}
            data-testid="mc-console-log"
            className="h-40 overflow-y-auto rounded-lg border border-border bg-background p-2.5 font-mono text-xs leading-5 text-foreground"
          >
            {lines.map((line, i) => (
              <div
                key={i}
                className={cn(
                  "break-words whitespace-pre-wrap",
                  line.kind === "cmd" && "text-muted-foreground",
                  line.kind === "err" && "text-status-error",
                  line.kind === "sys" && "text-muted-foreground italic",
                )}
              >
                {line.text}
              </div>
            ))}
          </div>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <Input
              data-testid="mc-console-input"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={server.edition === "bedrock" ? "Bedrock has no console" : "Type a command — try “list”"}
              disabled={server.edition === "bedrock" || sending}
              autoComplete="off"
              spellCheck={false}
              className="h-9 font-mono text-xs max-md:h-11"
              aria-label={`Console command for ${server.name}`}
            />
            <Button
              data-testid="mc-console-send"
              type="submit"
              variant="outline"
              className="h-9 shrink-0 gap-1.5 max-md:h-11"
              disabled={!command.trim() || sending || server.edition === "bedrock"}
            >
              {sending ? <Spinner /> : null}
              Send
            </Button>
          </form>

          <div>
            <p className="text-xs font-medium text-muted-foreground">Players online</p>
            {players === null ? (
              <p className="mt-1 text-xs text-muted-foreground">Loading…</p>
            ) : players.length === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {server.status === "running" ? "No one is online right now." : "The server isn't running."}
              </p>
            ) : (
              <ul className="mt-1.5 flex flex-wrap gap-1">
                {players.map((p) => (
                  <li
                    key={p.uuid || p.name}
                    title={p.op ? "Operator" : undefined}
                    className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-muted-foreground"
                  >
                    {p.name}
                    {p.op ? " (op)" : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </article>
  );
}
