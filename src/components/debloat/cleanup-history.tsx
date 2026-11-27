"use client";

import type { CleanupHistoryEntry } from "@/app/api/debloat/service";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { Bytes } from "./category-section";
import { formatWhen, plural } from "./copy";

export function CleanupHistory({
  entries,
  error,
}: {
  entries: CleanupHistoryEntry[] | null;
  error: string | null;
}) {
  return (
    <Card
      data-testid="debloat-history"
      aria-labelledby="debloat-history-title"
      role="region"
      className="gap-0 pb-0"
    >
      <CardHeader className="border-b pb-4">
        <CardTitle id="debloat-history-title">Recent cleanups</CardTitle>
        <CardDescription>The last 20 cleanups on this server.</CardDescription>
      </CardHeader>
      {error ? (
        <CardContent className="py-4">
          <p className="text-sm text-muted-foreground">Couldn&apos;t load cleanup history. {error}</p>
        </CardContent>
      ) : entries === null ? (
        <CardContent className="space-y-2 py-4" aria-hidden>
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-2/3" />
        </CardContent>
      ) : entries.length === 0 ? (
        <CardContent className="py-6">
          <p className="text-sm text-muted-foreground">No cleanups yet. Your first one will show up here.</p>
        </CardContent>
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 pl-4 text-xs font-normal text-muted-foreground">Date</TableHead>
              <TableHead className="h-9 text-right text-xs font-normal text-muted-foreground">Reclaimed</TableHead>
              <TableHead className="h-9 text-right text-xs font-normal text-muted-foreground">Removed</TableHead>
              <TableHead className="h-9 pr-4 text-right text-xs font-normal text-muted-foreground">Failed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => (
              <TableRow key={entry.id} data-testid="debloat-history-row">
                <TableCell className="py-2.5 pl-4 whitespace-normal">
                  <time dateTime={entry.at} className="text-foreground">
                    {formatWhen(entry.at)}
                  </time>
                </TableCell>
                <TableCell className="py-2.5 text-right text-foreground">
                  <Bytes bytes={entry.bytesReclaimed} />
                </TableCell>
                <TableCell className="py-2.5 text-right text-muted-foreground tabular-nums">
                  {plural(entry.removed, "item", "items")}
                </TableCell>
                <TableCell
                  className={cn(
                    "py-2.5 pr-4 text-right tabular-nums",
                    entry.failed > 0 ? "text-status-error" : "text-muted-foreground",
                  )}
                >
                  {entry.failed}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}
