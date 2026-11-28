"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Terminal, User } from "@/components/icons";
import { Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api-client";
import type { Player } from "@/lib/adapters/minecraft";
import { cn } from "@/lib/utils";
import { useMinecraftServer } from "../server-context";

interface ConsoleLine {
  kind: "cmd" | "out" | "err" | "sys";
  text: string;
}

const HISTORY_LIMIT = 20;
const LINE_CAP = 2000;

/**
 * Console tab: the live container log (polled every 2.5s) merged with the rcon
 * command box — ArrowUp/Down walks the last 20 commands, kept per-server in
 * sessionStorage. Players online refresh alongside the status poll.
 */
export function MinecraftConsoleTab() {
  const { server, refresh } = useMinecraftServer();
  const [lines, setLines] = useState<ConsoleLine[]>([
    { kind: "sys", text: "Console ready — commands are sent to the server console." },
  ]);
  const [command, setCommand] = useState("");
  const [sending, setSending] = useState(false);
  const [players, setPlayers] = useState<Player[] | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef(-1);
  const draftRef = useRef("");

  const historyKey = `home.mc.history.${server.id}`;
  const consoleEnabled = server.edition === "java";

  // Load the per-server command history once.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(historyKey);
      const parsed = raw ? JSON.parse(raw) : [];
      historyRef.current = Array.isArray(parsed)
        ? parsed.filter((c): c is string => typeof c === "string").slice(-HISTORY_LIMIT)
        : [];
    } catch {
      historyRef.current = [];
    }
    historyIndexRef.current = -1;
  }, [historyKey]);

  // Live server log — poll the container's docker logs and append only new
  // lines (dedupe on ts|stream|text; the same second can legitimately repeat).
  const seenRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const cid = server.containerId;
    if (!cid) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pull = async () => {
      const out = await apiFetch<{ lines: { ts: string; stream: string; text: string }[] }>(
        `/api/containers/${encodeURIComponent(cid)}/logs?tail=200`,
      );
      if (cancelled || !out.ok) {
        if (!cancelled) timer = setTimeout(() => void pull(), 4000);
        return;
      }
      const seen = seenRef.current;
      if (seen.size > 6000) seen.clear();
      const fresh: ConsoleLine[] = [];
      for (const l of out.data.lines) {
        const key = `${l.ts}|${l.stream}|${l.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        fresh.push({ kind: l.stream === "stderr" ? "err" : "out", text: l.text });
      }
      if (fresh.length > 0) setLines((prev) => [...prev, ...fresh].slice(-LINE_CAP));
      timer = setTimeout(() => void pull(), 2500);
    };
    void pull();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [server.containerId]);

  // Players refresh with the poll (status / online count changes).
  useEffect(() => {
    let cancelled = false;
    void apiFetch<{ players: Player[] }>(`/api/minecraft/servers/${server.id}/players`).then((out) => {
      if (!cancelled && out.ok) setPlayers(out.data.players);
    });
    return () => {
      cancelled = true;
    };
  }, [server.id, server.status, server.players.online]);

  // Keep the log pinned to the bottom as lines arrive.
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines]);

  function pushHistory(cmd: string) {
    const next = [...historyRef.current.filter((c) => c !== cmd), cmd].slice(-HISTORY_LIMIT);
    historyRef.current = next;
    try {
      sessionStorage.setItem(historyKey, JSON.stringify(next));
    } catch {
      /* storage full / unavailable — history just isn't persisted */
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const history = historyRef.current;
    if (e.key === "ArrowUp") {
      if (history.length === 0) return;
      e.preventDefault();
      if (historyIndexRef.current === -1) draftRef.current = command;
      const next = historyIndexRef.current === -1 ? history.length - 1 : Math.max(0, historyIndexRef.current - 1);
      historyIndexRef.current = next;
      setCommand(history[next]);
    } else if (e.key === "ArrowDown") {
      if (historyIndexRef.current === -1) return;
      e.preventDefault();
      const next = historyIndexRef.current + 1;
      if (next >= history.length) {
        historyIndexRef.current = -1;
        setCommand(draftRef.current);
      } else {
        historyIndexRef.current = next;
        setCommand(history[next]);
      }
    }
  }

  async function send() {
    const cmd = command.trim();
    if (!cmd || sending) return;
    setSending(true);
    pushHistory(cmd);
    historyIndexRef.current = -1;
    draftRef.current = "";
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
    if (cmd.toLowerCase() === "stop") void refresh();
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_240px]">
      <Card size="sm" data-testid="mc-console">
        <CardHeader className="border-b">
          <CardTitle className="flex items-center gap-2">
            <Terminal size={16} aria-hidden />
            Console
          </CardTitle>
          <CardDescription>
            {consoleEnabled
              ? "Live server log — commands go straight to the console. Press ↑ for history."
              : "Live server log — Bedrock has no rcon, so commands are unavailable."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 pt-4">
          <div
            ref={logRef}
            data-testid="mc-console-log"
            className="h-[45vh] min-h-72 overflow-y-auto rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 text-foreground"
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
              onKeyDown={onKeyDown}
              placeholder={consoleEnabled ? "Type a command — try “list”" : "Bedrock has no console"}
              disabled={!consoleEnabled || sending}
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
              disabled={!command.trim() || sending || !consoleEnabled}
            >
              {sending ? <Spinner /> : null}
              Send
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card size="sm" data-testid="mc-players">
        <CardHeader className="border-b">
          <CardTitle className="flex items-center gap-2">
            <User size={16} aria-hidden />
            Players online
          </CardTitle>
          <CardDescription className="tabular-nums">
            {server.players.online} of {server.players.max} slots used
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          {players === null ? (
            <p className="text-xs text-muted-foreground">Loading…</p>
          ) : players.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {server.status === "running" ? "No one is online right now." : "The server isn't running."}
            </p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {players.map((p) => (
                <li
                  key={p.uuid || p.name}
                  title={p.op ? "Operator" : undefined}
                  className="flex items-center gap-1.5 rounded-md border border-border bg-muted/40 py-0.5 pl-0.5 pr-1.5 font-mono text-[11px] leading-4 text-muted-foreground"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- tiny remote avatar */}
                  <img
                    src={`https://mc-heads.net/avatar/${encodeURIComponent(p.name)}/16`}
                    width={16}
                    height={16}
                    alt=""
                    loading="lazy"
                    className="size-4 rounded-sm"
                  />
                  {p.name}
                  {p.op ? " (op)" : ""}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
