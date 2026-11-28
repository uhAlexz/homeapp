"use client";

import Link from "next/link";
import { Clock, Download, Storage, Volume } from "@/components/icons";
import { useProject } from "@/components/project/project-context";
import { EmptyState } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatBytes } from "@/lib/format";
import type { ProjectStorage } from "@/lib/storage/types";
import { ComingSoonBadge, ErrorPanel, TabBody, TabSkeleton, sizeLabel, useApiGet } from "./tab-shared";

/** Backups placeholder: explains the feature and lists the volumes a backup would include. */
export function BackupsTab() {
  const { detail } = useProject();
  const { project } = detail;
  const { data, error, reload } = useApiGet<ProjectStorage>(`/api/projects/${encodeURIComponent(project.id)}/storage`);
  const stackName = (id: string | null) => detail.stacks.find((s) => s.id === id)?.name ?? "No stack";
  const schedulesHref = `/projects/${project.slug}/schedules`;

  const bindCount = data?.totals.bindMounts ?? 0;
  const knownTotal = data?.volumes.filter((v) => v.size >= 0).reduce((n, v) => n + v.size, 0) ?? 0;

  return (
    <TabBody>
      <Card size="sm">
        <CardHeader className="border-b">
          <CardTitle>Backups</CardTitle>
          <CardDescription>
            Back up the named volumes of this project to a compressed archive in Home&apos;s data folder, on demand or on a
            schedule. Restoring puts a volume back exactly as it was. Remote targets (S3, SFTP) come later.
          </CardDescription>
          <CardAction className="flex flex-wrap items-center justify-end gap-2">
            <ComingSoonBadge />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          <Button disabled className="max-md:h-11" data-testid="backups-run-now">
            <Download size={14} aria-hidden />
            Back up now
          </Button>
          <Button variant="outline" disabled className="max-md:h-11" data-testid="backups-create-schedule">
            <Clock size={14} aria-hidden />
            Create schedule
          </Button>
          <p className="text-sm text-muted-foreground">
            Until then, restart, redeploy and update jobs can run on a timetable in{" "}
            <Link href={schedulesHref} className="text-foreground underline underline-offset-4">
              Schedules
            </Link>
            .
          </p>
        </CardContent>
      </Card>

      {error && !data ? (
        <ErrorPanel title="Couldn't list the project's volumes" error={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TabSkeleton cards={1} label="Loading volumes" />
      ) : data.volumes.length === 0 ? (
        <EmptyState
          icon={Storage}
          title="Nothing to back up yet"
          description={
            bindCount > 0
              ? "This project keeps its data in bind mounts (host folders), not named volumes. Back those folders up with your usual host tools."
              : "This project has no named volumes. Deploy a stack that declares volumes and they show up here."
          }
          action={
            <Button asChild size="sm" variant="outline" className="max-md:h-11">
              <Link href={`/projects/${project.slug}/storage`}>View storage</Link>
            </Button>
          }
        />
      ) : (
        <Card size="sm" data-testid="backups-volumes">
          <CardHeader>
            <CardTitle>What would be backed up</CardTitle>
            <CardDescription>
              {data.volumes.length} named {data.volumes.length === 1 ? "volume" : "volumes"}
              {data.sizesAvailable ? `, about ${formatBytes(knownTotal)} before compression` : ""}.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Volume</TableHead>
                    <TableHead className="hidden sm:table-cell">Stack</TableHead>
                    <TableHead className="text-right">Size</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.volumes.map((v) => (
                    <TableRow key={v.name} data-testid={`backups-volume-${v.name}`}>
                      <TableCell>
                        <span className="flex min-w-0 items-center gap-2">
                          <Volume size={14} aria-hidden className="shrink-0 text-muted-foreground" />
                          <span
                            className="truncate font-mono text-xs"
                            title={v.name}
                            data-context-copy={v.name}
                            data-context-copy-label="Copy volume name"
                          >
                            {v.name}
                          </span>
                        </span>
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground sm:table-cell">{stackName(v.stackId)}</TableCell>
                      <TableCell className={`text-right tabular-nums ${v.size < 0 ? "text-muted-foreground" : ""}`}>{sizeLabel(v.size)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
          {bindCount > 0 ? (
            <CardFooter>
              <p className="text-xs text-muted-foreground">
                {bindCount} bind {bindCount === 1 ? "mount is" : "mounts are"} not included; back up those host folders with your usual tools.
              </p>
            </CardFooter>
          ) : null}
        </Card>
      )}
    </TabBody>
  );
}
