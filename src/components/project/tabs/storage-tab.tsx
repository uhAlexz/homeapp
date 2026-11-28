"use client";

import Link from "next/link";
import { useState } from "react";
import { ContextMenuTarget, copyText } from "@/components/context-menu";
import { FileManager } from "@/components/files/file-manager";
import { Copy, Folder, Restart, Storage, Volume } from "@/components/icons";
import { useProject } from "@/components/project/project-context";
import { EmptyState } from "@/components/projects/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatBytes } from "@/lib/format";
import type { ProjectStorage, StorageMount, StorageStackGroup, StorageVolume } from "@/lib/storage/types";
import type { StackView } from "@/lib/stacks/service";
import { ErrorPanel, TabBody, TabSkeleton, sizeLabel, useApiGet } from "./tab-shared";

const TYPE_LABEL: Record<StorageMount["type"], string> = {
  volume: "Volume",
  bind: "Bind mount",
  tmpfs: "tmpfs",
  other: "Other",
};

function Stat({ label, value, detail, testId }: { label: string; value: string; detail?: string; testId?: string }) {
  return (
    <div className="min-w-0 space-y-0.5" data-testid={testId}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold tracking-tight tabular-nums">{value}</p>
      {detail ? <p className="text-xs text-muted-foreground">{detail}</p> : null}
    </div>
  );
}

function TotalsCard({ data }: { data: ProjectStorage }) {
  const { totals } = data;
  return (
    <Card size="sm" data-testid="storage-totals">
      <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Named volumes" value={String(totals.volumes)} testId="storage-total-volumes" />
        <Stat
          label="Total size"
          value={data.sizesAvailable ? formatBytes(totals.bytes) : "Unknown"}
          detail={
            !data.sizesAvailable
              ? "Docker didn't report sizes"
              : totals.unknownSizes > 0
                ? `${totals.unknownSizes} with unknown size`
                : undefined
          }
          testId="storage-total-size"
        />
        <Stat label="Bind mounts" value={String(totals.bindMounts)} />
        <Stat label="tmpfs mounts" value={String(totals.tmpfsMounts)} />
      </CardContent>
    </Card>
  );
}

function usedBy(v: StorageVolume): string {
  const outside = v.refCount >= 0 ? v.refCount - v.containers.length : 0;
  const parts = v.containers.length > 0 ? [v.containers.join(", ")] : [];
  if (outside > 0) parts.push(`${outside} ${outside === 1 ? "container" : "containers"} outside this project`);
  return parts.join(" and ") || "No container";
}

function VolumesCard({ volumes, stackName }: { volumes: StorageVolume[]; stackName: (id: string | null) => string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Volumes</CardTitle>
        <CardDescription>Named volumes keep data when containers are recreated. Right-click a row to copy its name or path.</CardDescription>
      </CardHeader>
      <CardContent>
        {volumes.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            This project doesn&apos;t use named volumes. Data in bind mounts lives in the host folders listed below.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead className="hidden md:table-cell">Stack</TableHead>
                  <TableHead className="text-right">Size</TableHead>
                  <TableHead className="hidden sm:table-cell">Used by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {volumes.map((v) => (
                  <ContextMenuTarget
                    key={v.name}
                    label={v.name}
                    items={[
                      { label: "Copy volume name", icon: Copy, onSelect: () => void copyText(v.name) },
                      v.mountpoint ? { label: "Copy host path", icon: Copy, onSelect: () => void copyText(v.mountpoint) } : null,
                    ]}
                  >
                    <TableRow data-testid={`storage-volume-${v.name}`}>
                      <TableCell className="max-w-[18rem]">
                        <div className="flex min-w-0 items-center gap-2">
                          <Volume size={14} aria-hidden className="shrink-0 text-muted-foreground" />
                          <span className="truncate font-mono text-xs" title={v.name}>
                            {v.name}
                          </span>
                          {v.unused ? (
                            <Badge variant="outline" className="font-normal text-muted-foreground">
                              Not mounted
                            </Badge>
                          ) : null}
                          {v.sharedOutside ? (
                            <Badge variant="outline" className="font-normal text-muted-foreground">
                              Shared
                            </Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground md:table-cell">{stackName(v.stackId)}</TableCell>
                      <TableCell className={`text-right tabular-nums ${v.size < 0 ? "text-muted-foreground" : ""}`}>
                        {sizeLabel(v.size)}
                      </TableCell>
                      <TableCell className="hidden max-w-[20rem] truncate text-muted-foreground sm:table-cell" title={usedBy(v)}>
                        {usedBy(v)}
                      </TableCell>
                    </TableRow>
                  </ContextMenuTarget>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Browse card: pick a volume (or a stack's files) and manage it with the shared Files API. */
function BrowseFilesCard({ volumes, stacks }: { volumes: StorageVolume[]; stacks: StackView[] }) {
  const targets = [
    ...volumes.map((v) => ({ value: `volume:${v.name}`, label: `Volume: ${v.name}` })),
    ...stacks
      .filter((s) => s.managed || s.composePath)
      .map((s) => ({ value: `stack:${s.id}`, label: `Files: ${s.name}` })),
  ];
  const [target, setTarget] = useState<string | null>(targets[0]?.value ?? null);
  const selected = targets.find((t) => t.value === target) ?? targets[0] ?? null;
  return (
    <Card size="sm" data-testid="storage-browse">
      <CardHeader>
        <CardTitle>Browse files</CardTitle>
        <CardDescription>Look inside a volume or a stack&apos;s files — edit configs, upload and delete.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {targets.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            Nothing to browse yet. Volumes and stack files show up once the project has stacks or containers.
          </p>
        ) : (
          <>
            <Select value={selected?.value} onValueChange={setTarget}>
              <SelectTrigger aria-label="Browse target" className="max-w-sm max-md:h-11" data-testid="storage-browse-target">
                <SelectValue placeholder="Choose what to browse" />
              </SelectTrigger>
              <SelectContent position="popper">
                {targets.map((t) => (
                  <SelectItem key={t.value} value={t.value} className="pointer-coarse:min-h-11">
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selected ? (
              selected.value.startsWith("volume:") ? (
                <FileManager key={selected.value} volume={selected.value.slice("volume:".length)} title={selected.label.replace(/^Volume: /, "")} />
              ) : (
                <FileManager key={selected.value} stack={selected.value.slice("stack:".length)} title={selected.label.replace(/^Files: /, "")} />
              )
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function MountSource({ m }: { m: StorageMount }) {
  if (m.type === "tmpfs") return <span className="text-muted-foreground">In memory</span>;
  const text = m.type === "volume" ? (m.name ?? m.source) : m.source;
  return (
    <span className="block truncate font-mono text-xs" title={m.type === "volume" ? `${m.name ?? ""}\n${m.source}` : m.source}>
      {text || "—"}
    </span>
  );
}

function StackMountsCard({ group, slug }: { group: StorageStackGroup; slug: string }) {
  const rows = group.containers.flatMap((c) =>
    c.error || c.mounts.length === 0 ? [{ c, m: null as StorageMount | null }] : c.mounts.map((m) => ({ c, m })),
  );
  return (
    <Card size="sm" data-testid={`storage-stack-${group.stackId ?? "other"}`}>
      <CardHeader>
        <CardTitle>{group.stackId ? `Mounts in ${group.name}` : "Mounts of other containers"}</CardTitle>
        <CardDescription>
          {group.composeProject ? (
            <>
              Compose project <code className="font-mono text-xs">{group.composeProject}</code>
            </>
          ) : (
            "Containers assigned to this project by hand."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {group.containers.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            <p>No containers yet. Deploy this stack to see its volumes and bind mounts.</p>
            <Button asChild size="sm" variant="outline" className="max-md:h-11">
              <Link href={`/projects/${slug}/containers`}>Go to containers</Link>
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Container</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead className="hidden md:table-cell">Source</TableHead>
                  <TableHead>Mounted at</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Mode</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ c, m }, i) =>
                  m === null ? (
                    <TableRow key={`${c.id}-none`}>
                      <TableCell className="font-medium">{c.name}</TableCell>
                      <TableCell colSpan={4} className={c.error ? "text-destructive" : "text-muted-foreground"}>
                        {c.error ? `Couldn't inspect: ${c.error}` : "No mounts. Data is lost when this container is recreated."}
                      </TableCell>
                    </TableRow>
                  ) : (
                    <ContextMenuTarget
                      key={`${c.id}-${m.destination}-${i}`}
                      label={c.name}
                      items={[
                        m.type === "volume" && m.name
                          ? { label: "Copy volume name", icon: Copy, onSelect: () => void copyText(m.name!) }
                          : null,
                        m.source
                          ? {
                              label: m.type === "bind" ? "Copy host path" : "Copy volume path",
                              icon: Copy,
                              onSelect: () => void copyText(m.source),
                            }
                          : null,
                        { label: "Copy container path", icon: Copy, onSelect: () => void copyText(m.destination) },
                      ]}
                    >
                      <TableRow data-testid={`storage-mount-${c.name}-${m.destination}`}>
                        <TableCell className="font-medium">{c.name}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="gap-1 font-normal">
                            {m.type === "volume" ? <Volume size={12} aria-hidden /> : m.type === "bind" ? <Folder size={12} aria-hidden /> : null}
                            {TYPE_LABEL[m.type]}
                          </Badge>
                        </TableCell>
                        <TableCell className="hidden max-w-[16rem] md:table-cell">
                          <MountSource m={m} />
                        </TableCell>
                        <TableCell className="max-w-[14rem]">
                          <span className="block truncate font-mono text-xs" title={m.destination}>
                            {m.destination}
                          </span>
                        </TableCell>
                        <TableCell className="hidden text-right sm:table-cell">
                          <span className={m.mode === "ro" ? "text-muted-foreground" : ""}>{m.mode === "ro" ? "Read-only" : "Read-write"}</span>
                        </TableCell>
                      </TableRow>
                    </ContextMenuTarget>
                  ),
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function StorageTab() {
  const { detail } = useProject();
  const { project } = detail;
  const { data, error, loading, reload } = useApiGet<ProjectStorage>(`/api/projects/${encodeURIComponent(project.id)}/storage`);

  if (error && !data) {
    return <ErrorPanel title="Couldn't load storage" error={error} onRetry={() => void reload()} testId="storage-error" />;
  }
  if (!data) return <TabSkeleton cards={3} label="Loading storage" />;

  const stackName = (id: string | null) => detail.stacks.find((s) => s.id === id)?.name ?? (id ? "Unknown stack" : "None");
  const hasContainers = data.stacks.some((g) => g.containers.length > 0);

  return (
    <TabBody>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Volumes and folders the project&apos;s containers read and write.</p>
        <Button variant="outline" size="sm" className="max-md:h-11" onClick={() => void reload()} disabled={loading} data-testid="storage-refresh">
          <Restart size={14} aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : undefined} />
          Refresh
        </Button>
      </div>

      {!data.docker.reachable ? (
        <ErrorPanel
          title="Docker isn't reachable"
          error={{ message: data.docker.message ?? "Home couldn't talk to Docker.", hint: "Check that Docker is running and Home can access its socket, then refresh.", status: 503 }}
          onRetry={() => void reload()}
        />
      ) : null}

      {data.docker.reachable && !hasContainers && data.volumes.length === 0 ? (
        <EmptyState
          icon={Storage}
          title="Nothing stored yet"
          description={
            detail.stacks.length === 0
              ? "This project has no stacks. Add a stack; its volumes and bind mounts show up here."
              : "No containers are running for this project. Deploy a stack to create its volumes."
          }
          action={
            <Button asChild size="sm" className="max-md:h-11">
              <Link href={`/projects/${project.slug}/containers`}>Go to containers</Link>
            </Button>
          }
        />
      ) : (
        <>
          <TotalsCard data={data} />
          <VolumesCard volumes={data.volumes} stackName={stackName} />
          <BrowseFilesCard volumes={data.volumes} stacks={detail.stacks} />
          {data.stacks.map((g) => (
            <StackMountsCard key={g.stackId ?? "other"} group={g} slug={project.slug} />
          ))}
        </>
      )}
    </TabBody>
  );
}
