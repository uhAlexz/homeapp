"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Search } from "@/components/icons";
import { StatusDot } from "@/components/status-dot";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { ContainerSummary, LogLine } from "@/lib/docker/types";
import { cn } from "@/lib/utils";
import { Spinner } from "./parts";
import { OFFLINE_MESSAGE, containerStatus } from "./shared";

const POLL_MS = 3_000;
const NEAR_BOTTOM_PX = 48;
const TAILS = [200, 500, 1000] as const;
type Tail = (typeof TAILS)[number];

// ---------------------------------------------------------------------------
// Panel: toolbar (container, tail, follow, search) + terminal
// ---------------------------------------------------------------------------

export function LogsPanel({
  containers,
  selected,
  onSelect,
}: {
  containers: ContainerSummary[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const [tail, setTail] = useState<Tail>(200);
  const [follow, setFollow] = useState(true);
  const [query, setQuery] = useState("");
  const container = containers.find((c) => c.id === selected);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* One row on desktop (search grows to fill); wraps container / lines+follow / search on narrow widths. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Select value={selected} onValueChange={onSelect}>
          <SelectTrigger
            aria-label="Container"
            className="h-9! w-full min-w-0 sm:w-52 max-md:h-11!"
          >
            <SelectValue placeholder="Choose a container" />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {containers.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                <StatusDot status={containerStatus(c)} className="size-2" />
                <span className="truncate font-mono text-xs">{c.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-3">
          <Select value={String(tail)} onValueChange={(v) => setTail(Number(v) as Tail)}>
            <SelectTrigger aria-label="Lines to load" className="h-9! w-[7.5rem] max-md:h-11!">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              {TAILS.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  <span className="tabular-nums">{n} lines</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="flex min-h-9 items-center gap-2">
            <Switch id="logs-follow" checked={follow} onCheckedChange={setFollow} />
            <Label htmlFor="logs-follow" className="cursor-pointer font-normal text-muted-foreground">
              Follow
            </Label>
          </div>
        </div>

        <InputGroup className="h-9 w-full sm:w-auto sm:min-w-40 sm:flex-1 max-md:h-11">
          <InputGroupInput
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search logs..."
            aria-label="Search logs"
            autoComplete="off"
            spellCheck={false}
          />
          <InputGroupAddon align="inline-end">
            <Search size={16} aria-hidden />
          </InputGroupAddon>
        </InputGroup>
      </div>

      {container ? (
        <div className="min-h-0 flex-1">
          <LogsViewer
            key={`${container.id}:${tail}`}
            containerId={container.id}
            tail={tail}
            follow={follow}
            query={query}
          />
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

function highlight(text: string, q: string): ReactNode {
  if (!q) return text;
  const lower = text.toLowerCase();
  const out: ReactNode[] = [];
  let from = 0;
  let at = lower.indexOf(q, from);
  while (at !== -1) {
    if (at > from) out.push(text.slice(from, at));
    out.push(
      <mark key={at} className="rounded-[2px] bg-white/25 text-white">
        {text.slice(at, at + q.length)}
      </mark>,
    );
    from = at + q.length;
    at = lower.indexOf(q, from);
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

function Terminal({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex h-full min-h-72 flex-col overflow-hidden rounded-lg border border-border bg-black">
      {children}
      {footer ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/10 px-3 py-1.5 font-mono text-[11px] text-neutral-500 tabular-nums">
          {footer}
        </div>
      ) : null}
    </div>
  );
}

export function LogsViewer({
  containerId,
  tail,
  follow,
  query = "",
}: {
  containerId: string;
  tail: number;
  follow: boolean;
  /** Client-side line filter (case-insensitive). */
  query?: string;
}) {
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/containers/${encodeURIComponent(containerId)}/logs?tail=${tail}`,
        { cache: "no-store" },
      );
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          data && typeof data === "object" && "error" in data && typeof data.error === "string"
            ? data.error
            : `Request failed (${res.status}).`;
        setError(msg);
        return;
      }
      setError(null);
      setLines((data as { lines?: LogLine[] }).lines ?? []);
    } catch {
      setError(OFFLINE_MESSAGE);
    }
  }, [containerId, tail]);

  useEffect(() => {
    // Remounts (key change) reset state; follow only toggles the poll.
    void Promise.resolve().then(load);
    if (!follow) return;
    const t = window.setInterval(() => {
      if (!document.hidden) void Promise.resolve().then(load);
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [load, follow]);

  // Turning follow on jumps back to the newest line.
  useEffect(() => {
    if (!follow) return;
    stickRef.current = true;
    scrollToBottom();
  }, [follow, scrollToBottom]);

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!lines) return [];
    const numbered = lines.map((line, i) => ({ line, n: i + 1 }));
    return q ? numbered.filter(({ line }) => line.text.toLowerCase().includes(q)) : numbered;
  }, [lines, q]);

  // Keep the newest line in view while the user hasn't scrolled up.
  useEffect(() => {
    if (stickRef.current) scrollToBottom();
  }, [visible, scrollToBottom]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  }

  if (error) {
    return (
      <Terminal>
        <div role="alert" className="flex flex-1 items-center justify-center p-6 text-center">
          <p className="max-w-sm font-mono text-xs text-red-400">{error}</p>
        </div>
      </Terminal>
    );
  }
  if (lines === null) {
    return (
      <Terminal>
        <div className="flex flex-1 items-center justify-center text-neutral-500">
          <Spinner size={20} />
          <span className="sr-only">Loading logs</span>
        </div>
      </Terminal>
    );
  }
  if (lines.length === 0) {
    return (
      <Terminal>
        <div className="flex flex-1 items-center justify-center p-6">
          <p className="font-mono text-xs text-neutral-500">No logs yet for this container.</p>
        </div>
      </Terminal>
    );
  }

  return (
    <Terminal
      footer={
        <>
          <span>
            {q
              ? `${visible.length} of ${lines.length} lines match`
              : `Last ${lines.length} lines`}
          </span>
          <span>{follow ? "Following" : "Paused"}</span>
        </>
      }
    >
      <div
        ref={scrollRef}
        onScroll={onScroll}
        data-testid="logs-viewer"
        role="log"
        aria-label="Container logs"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <div className="py-2">
          {visible.length === 0 ? (
            <div className="px-3 text-neutral-500">No lines match &ldquo;{query.trim()}&rdquo;.</div>
          ) : (
            visible.map(({ line, n }) => (
              <div
                key={n}
                className="grid grid-cols-[2.75rem_4.25rem_minmax(0,1fr)] gap-x-2 px-3 hover:bg-white/[0.04] max-sm:grid-cols-[4rem_minmax(0,1fr)]"
              >
                <span className="text-right text-neutral-600 select-none max-sm:hidden" aria-hidden>
                  {n}
                </span>
                <span
                  className="whitespace-pre text-neutral-500 select-none"
                  title={line.ts || undefined}
                >
                  {line.ts ? line.ts.slice(11, 19) : ""}
                </span>
                <span
                  className={cn(
                    "break-words whitespace-pre-wrap [overflow-wrap:anywhere]",
                    line.stream === "stderr" ? "text-red-400" : "text-neutral-200",
                  )}
                >
                  {highlight(line.text || " ", q)}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </Terminal>
  );
}
