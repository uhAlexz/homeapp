"use client";

import type { CleanupHistoryEntry } from "@/app/api/debloat/service";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "@/lib/format";
import { exactBytes, plural } from "./copy";

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function CleanupHistory({
  entries,
  error,
}: {
  entries: CleanupHistoryEntry[] | null;
  error: string | null;
}) {
  return (
    <section data-testid="debloat-history" aria-labelledby="debloat-history-title" className="space-y-3">
      <h2 id="debloat-history-title" className="text-base font-medium text-foreground">
        Recent cleanups
      </h2>
      {error ? (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
          Couldn&apos;t load cleanup history. {error}
        </p>
      ) : entries === null ? (
        <div className="space-y-2" aria-hidden>
          <Skeleton className="h-12 rounded-xl" />
          <Skeleton className="h-12 rounded-xl" />
        </div>
      ) : entries.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
          No cleanups yet. Your first one will show up here.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex min-h-12 flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:items-center sm:gap-4"
            >
              <time dateTime={entry.at} className="text-sm text-foreground sm:w-48 sm:shrink-0">
                {formatWhen(entry.at)}
              </time>
              <span className="flex-1 text-sm text-muted-foreground">
                {plural(entry.removed, "item removed", "items removed")}
                {entry.failed > 0 ? (
                  <span className="text-status-error">, {plural(entry.failed, "failed", "failed")}</span>
                ) : null}
              </span>
              <span
                className="text-sm text-foreground tabular-nums sm:text-right"
                title={exactBytes(entry.bytesReclaimed)}
              >
                {formatBytes(entry.bytesReclaimed)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
