"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { LogLine } from "@/lib/docker/types";
import { cn } from "@/lib/utils";

const POLL_MS = 3_000;
const NEAR_BOTTOM_PX = 48;

export function LogsViewer({
  containerId,
  tail,
  follow,
}: {
  containerId: string;
  tail: number;
  follow: boolean;
}) {
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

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
      const next = (data as { lines?: LogLine[] }).lines ?? [];
      setLines(next);
      if (stickRef.current) {
        const el = scrollRef.current;
        if (el) requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
      }
    } catch {
      setError("Couldn't reach Home. Check your connection and try again.");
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

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  }

  if (error) {
    return (
      <div className="rounded-lg border border-status-error/40 bg-card p-4 text-sm text-status-error">
        {error}
      </div>
    );
  }
  if (lines === null) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-card/50">
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading logs" />
      </div>
    );
  }
  if (lines.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-border p-4">
        <p className="text-sm text-muted-foreground">No logs yet for this container.</p>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      data-testid="logs-viewer"
      className="h-full min-h-0 overflow-y-auto rounded-lg border border-border bg-card font-mono text-[13px] leading-relaxed"
    >
      <div className="px-3 py-2">
        {lines.map((line, i) => (
          <div
            key={i}
            className="grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-3 py-0.5"
          >
            <span className="whitespace-pre text-muted-foreground/60 select-none">
              {line.ts ? line.ts.slice(11, 19) : ""}
            </span>
            <span
              className={cn(
                "whitespace-pre-wrap break-words",
                line.stream === "stderr" ? "text-status-error" : "text-[#C9D4E6]",
              )}
            >
              {line.text || " "}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
