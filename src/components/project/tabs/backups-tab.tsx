"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Clock, Download, Plus, Storage } from "@/components/icons";
import { useProject } from "@/components/project/project-context";
import { EmptyState } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ProjectBackups } from "@/lib/backups/types";
import { formatBytes } from "@/lib/format";
import type { ProjectStorage } from "@/lib/storage/types";
import { BackupNowDialog } from "./backups-now-dialog";
import { BackupsTable } from "./backups-table";
import { ErrorPanel, TabBody, TabSkeleton, formatAbsolute, formatRelative, useApiGet, useNow } from "./tab-shared";

const BUSY_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;

/**
 * Backups tab: summary header (last backup, total size, schedules), the backup
 * history table, and the "Back up now" dialog. Polls fast while a backup or
 * restore is in flight.
 */
export function BackupsTab() {
  const { detail } = useProject();
  const { project } = detail;
  const stacks = detail.stacks.map((s) => ({ id: s.id, name: s.name }));
  const { data, error, reload } = useApiGet<ProjectBackups>(`/api/projects/${encodeURIComponent(project.id)}/backups`);
  const storage = useApiGet<ProjectStorage>(`/api/projects/${encodeURIComponent(project.id)}/storage`);
  const [dialogOpen, setDialogOpen] = useState(false);
  const now = useNow(30_000);

  const backups = data?.backups ?? [];
  const anyBusy = backups.some((b) => b.status === "queued" || b.status === "running" || b.restore?.status === "running");

  useEffect(() => {
    const t = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, anyBusy ? BUSY_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(t);
  }, [anyBusy, reload]);

  const schedulesHref = `/projects/${project.slug}/schedules`;
  const newBackupScheduleHref = `${schedulesHref}?new=backup`;
  const summary = data?.summary;
  const sched = summary?.schedules;

  if (error && !data) {
    return <ErrorPanel title="Couldn't load backups" error={error} onRetry={() => void reload()} testId="backups-error" />;
  }
  if (!data) return <TabSkeleton cards={1} label="Loading backups" />;

  return (
    <TabBody>
      <Card size="sm" data-testid="backups-volumes">
        <CardHeader className="border-b">
          <CardTitle>Backups</CardTitle>
          <CardDescription>
            Compressed archives of the project&apos;s named volumes and files, in{" "}
            <span className="font-medium text-foreground">{data.storage.target}</span>. Restore puts a volume back exactly
            as it was.
          </CardDescription>
          <CardAction className="flex flex-wrap items-center justify-end gap-2">
            <Button
              size="sm"
              className="max-md:h-11"
              onClick={() => setDialogOpen(true)}
              disabled={stacks.length === 0}
              title={stacks.length === 0 ? "Add a stack first" : undefined}
              data-testid="backup-now"
            >
              <Download size={14} aria-hidden />
              Back up now
            </Button>
            <Button asChild size="sm" variant="outline" className="max-md:h-11" data-testid="backup-schedule-new">
              <Link href={newBackupScheduleHref}>
                <Clock size={14} aria-hidden />
                New schedule
              </Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">Last backup</p>
            {summary?.lastSuccessAt ? (
              <p title={formatAbsolute(summary.lastSuccessAt)}>
                <time dateTime={summary.lastSuccessAt}>{formatRelative(summary.lastSuccessAt, now)}</time>
              </p>
            ) : (
              <p className="text-muted-foreground">Never</p>
            )}
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Stored</p>
            <p className="tabular-nums">
              {summary ? formatBytes(summary.totalBytes) : "—"}
              <span className="text-muted-foreground">
                {" "}
                in {summary?.count ?? 0} {summary?.count === 1 ? "archive" : "archives"}
              </span>
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Schedules</p>
            {sched && sched.total > 0 ? (
              <p>
                <Link href={schedulesHref} className="underline underline-offset-4">
                  {sched.enabled} of {sched.total} active
                </Link>
                {sched.nextRunAt ? (
                  <span className="text-muted-foreground" title={formatAbsolute(sched.nextRunAt)}>
                    {" "}
                    — next {formatRelative(sched.nextRunAt, now)}
                  </span>
                ) : null}
              </p>
            ) : (
              <p>
                <Link href={newBackupScheduleHref} className="underline underline-offset-4">
                  Create one
                </Link>
                <span className="text-muted-foreground"> for automatic backups</span>
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {stacks.length === 0 ? (
        <EmptyState
          icon={Storage}
          title="Add a stack to back up"
          description="Backups archive a stack's named volumes and files. This project has no stacks yet."
          action={
            <Button asChild size="sm" className="max-md:h-11">
              <Link href={`/projects/${project.slug}/containers`}>
                <Plus size={14} aria-hidden />
                Add a stack
              </Link>
            </Button>
          }
        />
      ) : backups.length === 0 ? (
        <EmptyState
          icon={Storage}
          title="No backups yet"
          description="Back up a stack's volumes now, or create a schedule to do it automatically."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="sm" className="max-md:h-11" onClick={() => setDialogOpen(true)} data-testid="backup-now-empty">
                <Download size={14} aria-hidden />
                Back up now
              </Button>
              <Button asChild size="sm" variant="outline" className="max-md:h-11">
                <Link href={newBackupScheduleHref}>New schedule</Link>
              </Button>
            </div>
          }
        />
      ) : (
        <Card size="sm" data-testid="backups-history">
          <CardHeader>
            <CardTitle>History</CardTitle>
            <CardDescription>{data.storage.dir}</CardDescription>
          </CardHeader>
          <CardContent>
            <BackupsTable backups={backups} onChanged={() => void reload()} />
          </CardContent>
        </Card>
      )}

      <BackupNowDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        projectId={project.id}
        stacks={stacks}
        volumes={storage.data?.volumes ?? []}
        onStarted={() => void reload()}
      />
    </TabBody>
  );
}
