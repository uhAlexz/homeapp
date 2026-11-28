"use client";

import { useEffect } from "react";
import { Spinner } from "@/components/projects/parts";
import { StatusDot } from "@/components/status-dot";
import { Skeleton } from "@/components/ui/skeleton";
import type { ScheduleRunView } from "@/lib/schedules/types";
import { ErrorPanel, formatAbsolute, formatDuration, formatRelative, useApiGet, useNow } from "./tab-shared";

const RUN_POLL_MS = 3_000;

export function RunStatus({ status }: { status: ScheduleRunView["status"] | string | null }) {
  if (status === "running") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm">
        <Spinner size={12} />
        Running
      </span>
    );
  }
  if (status === "success") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm">
        <StatusDot status="running" label="Succeeded" />
        Succeeded
      </span>
    );
  }
  if (status === "failed" || status === "invalid") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm">
        <StatusDot status="degraded" label={status === "invalid" ? "Invalid schedule" : "Failed"} />
        {status === "invalid" ? "Invalid schedule" : "Failed"}
      </span>
    );
  }
  return <span className="text-sm text-muted-foreground">Never run</span>;
}

/**
 * Run history of one schedule (expanded row). Polls while a run is in flight;
 * `refreshKey` changes (e.g. after "Run now") trigger a reload.
 */
export function ScheduleRuns({ scheduleId, refreshKey }: { scheduleId: string; refreshKey: number }) {
  const { data, error, reload } = useApiGet<{ runs: ScheduleRunView[] }>(
    `/api/schedules/${encodeURIComponent(scheduleId)}/runs?limit=20`,
  );
  const now = useNow(10_000);
  const running = data?.runs.some((r) => r.status === "running") ?? false;

  useEffect(() => {
    if (refreshKey === 0) return;
    void Promise.resolve().then(reload);
  }, [refreshKey, reload]);

  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => void reload(), RUN_POLL_MS);
    return () => window.clearInterval(t);
  }, [running, reload]);

  if (error && !data) return <ErrorPanel title="Couldn't load the run history" error={error} onRetry={() => void reload()} />;
  if (!data) {
    return (
      <div className="space-y-2" aria-busy="true">
        <span className="sr-only">Loading runs</span>
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-2/3" />
      </div>
    );
  }
  if (data.runs.length === 0) {
    return <p className="text-sm text-muted-foreground">No runs yet. Use Run now to try it, or wait for the next run.</p>;
  }

  return (
    <ul className="divide-y divide-border rounded-lg border border-border" data-testid={`schedule-runs-${scheduleId}`}>
      {data.runs.map((r) => (
        <li key={r.id} className="space-y-1.5 px-3 py-2" data-testid={`schedule-run-row-${r.id}`}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <RunStatus status={r.status} />
            <time dateTime={r.startedAt} title={formatAbsolute(r.startedAt)} className="text-sm text-muted-foreground">
              Started {formatRelative(r.startedAt, now)}
            </time>
            <span className="text-sm text-muted-foreground tabular-nums">
              {r.durationMs !== null ? `Took ${formatDuration(r.durationMs)}` : "In progress"}
            </span>
          </div>
          {r.error ? <p className="text-sm break-words text-destructive">{r.error}</p> : null}
          {r.output ? (
            <pre className="max-h-40 overflow-auto rounded-md bg-muted/50 px-2 py-1.5 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
              {r.output}
            </pre>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
