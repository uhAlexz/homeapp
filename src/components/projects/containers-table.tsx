"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Containers, Logs, More, Search } from "@/components/icons";
import { StatusDot } from "@/components/status-dot";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ContainerSummary } from "@/lib/docker/types";
import { formatBytes, formatPercent } from "@/lib/format";
import { EmptyState, Spinner } from "./parts";
import {
  ACTION_ICON,
  ACTION_LABEL,
  CONTAINER_ACTIONS,
  actionDisabled,
  api,
  containerStateLabel,
  containerStats,
  containerStatus,
  jsonInit,
  type ContainerAction,
} from "./shared";

// ---------------------------------------------------------------------------
// Containers of a group
// ---------------------------------------------------------------------------

export function ContainersTable({
  containers,
  pending,
  onAction,
  onLogs,
  emptyHint,
}: {
  containers: ContainerSummary[];
  /** `${action}:${containerId}` while a single-container action runs; any value disables actions. */
  pending: string | null;
  onAction: (action: ContainerAction, container: ContainerSummary) => void;
  onLogs: (container: ContainerSummary) => void;
  emptyHint: string;
}) {
  const showStats = containers.some((c) => {
    const s = containerStats(c);
    return s.cpu !== undefined || s.mem !== undefined;
  });

  if (containers.length === 0) {
    return <EmptyState icon={Containers} title="No containers" description={emptyHint} />;
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table className="table-fixed">
        <TableHeader className="bg-muted/40">
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-8 pl-3">
              <span className="sr-only">Status</span>
            </TableHead>
            <TableHead className="text-xs font-medium text-muted-foreground">Name</TableHead>
            <TableHead className="hidden text-xs font-medium text-muted-foreground sm:table-cell">
              Image
            </TableHead>
            <TableHead className="w-28 text-xs font-medium text-muted-foreground max-sm:hidden">
              State
            </TableHead>
            {showStats ? (
              <>
                <TableHead className="hidden w-16 text-right text-xs font-medium text-muted-foreground md:table-cell">
                  CPU
                </TableHead>
                <TableHead className="hidden w-20 text-right text-xs font-medium text-muted-foreground md:table-cell">
                  Memory
                </TableHead>
              </>
            ) : null}
            <TableHead className="w-12 pr-2">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {containers.map((c) => {
            const stats = containerStats(c);
            const busy = pending !== null;
            return (
              <TableRow key={c.id}>
                <TableCell className="pl-3">
                  <StatusDot status={containerStatus(c)} label={containerStateLabel(c)} />
                </TableCell>
                <TableCell className="min-w-0">
                  <div className="truncate font-mono text-xs text-foreground" title={c.name}>
                    {c.name}
                  </div>
                  <div
                    className="truncate text-xs text-muted-foreground sm:hidden"
                    title={c.image}
                  >
                    {c.image}
                  </div>
                </TableCell>
                <TableCell className="hidden min-w-0 sm:table-cell">
                  <div className="truncate text-xs text-muted-foreground" title={c.image}>
                    {c.image}
                  </div>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground max-sm:hidden">
                  <span className="block truncate" title={c.status}>
                    {containerStateLabel(c)}
                  </span>
                </TableCell>
                {showStats ? (
                  <>
                    <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums md:table-cell">
                      {stats.cpu !== undefined ? formatPercent(stats.cpu, 0) : "—"}
                    </TableCell>
                    <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums md:table-cell">
                      {stats.mem !== undefined ? formatBytes(stats.mem) : "—"}
                    </TableCell>
                  </>
                ) : null}
                <TableCell className="pr-2 text-right">
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground hover:text-foreground max-md:size-11"
                        aria-label={`Actions for ${c.name}`}
                      >
                        {pending?.endsWith(`:${c.id}`) ? <Spinner /> : <More size={16} aria-hidden />}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      {CONTAINER_ACTIONS.map((action) => {
                        const Icon = ACTION_ICON[action];
                        return (
                          <DropdownMenuItem
                            key={action}
                            disabled={busy || actionDisabled(action, [c])}
                            onSelect={() => onAction(action, c)}
                          >
                            <Icon size={16} aria-hidden />
                            {ACTION_LABEL[action]}
                          </DropdownMenuItem>
                        );
                      })}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => onLogs(c)}>
                        <Logs size={16} aria-hidden />
                        View logs
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Folder assignment (manual container membership by name)
// ---------------------------------------------------------------------------

export function FolderContainers({
  projectId,
  assigned,
  all,
  onSaved,
}: {
  projectId: string;
  assigned: ReadonlySet<string>;
  all: ContainerSummary[];
  onSaved: () => void;
}) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(assigned));
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  const sorted = useMemo(() => {
    // One row per name (assignments are by container name).
    const byName = new Map<string, ContainerSummary>();
    for (const c of all) if (!byName.has(c.name)) byName.set(c.name, c);
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [all]);

  const q = query.trim().toLowerCase();
  const visible = q
    ? sorted.filter((c) => c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q))
    : sorted;

  const visibleChecked = visible.filter((c) => checked.has(c.name)).length;
  const allState: boolean | "indeterminate" =
    visible.length > 0 && visibleChecked === visible.length
      ? true
      : visibleChecked > 0
        ? "indeterminate"
        : false;

  const dirty =
    checked.size !== assigned.size || [...checked].some((name) => !assigned.has(name));

  function toggle(name: string, on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  function toggleVisible(on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      for (const c of visible) {
        if (on) next.add(c.name);
        else next.delete(c.name);
      }
      return next;
    });
  }

  async function save() {
    setSaving(true);
    const out = await api<{ ok: boolean }>(
      `/api/projects/${projectId}/containers`,
      jsonInit("PUT", { containerNames: [...checked] }),
    );
    setSaving(false);
    if (out.ok) {
      toast.success("Containers updated");
      onSaved();
    } else {
      toast.error(out.error);
    }
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm">Folder containers</CardTitle>
        <CardDescription className="text-[13px]">
          Choose which containers belong to this folder. Membership follows the container name,
          so it survives recreates.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <InputGroup className="h-9 max-md:h-11">
          <InputGroupInput
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter containers..."
            aria-label="Filter containers"
            autoComplete="off"
          />
          <InputGroupAddon align="inline-end">
            <Search size={16} aria-hidden />
          </InputGroupAddon>
        </InputGroup>

        <div className="max-h-72 overflow-y-auto rounded-lg border border-border">
          <Table className="table-fixed">
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10 pl-3">
                  <Checkbox
                    checked={allState}
                    onCheckedChange={(v) => toggleVisible(v === true)}
                    aria-label="Select all"
                    disabled={visible.length === 0}
                    className="data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary/30"
                  />
                </TableHead>
                <TableHead className="text-xs font-medium text-muted-foreground">Name</TableHead>
                <TableHead className="hidden text-xs font-medium text-muted-foreground sm:table-cell">
                  Image
                </TableHead>
                <TableHead className="w-24 text-xs font-medium text-muted-foreground">
                  State
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={4} className="py-6 text-center text-sm text-muted-foreground">
                    {sorted.length === 0 ? "No containers on this host yet." : "Nothing matches."}
                  </TableCell>
                </TableRow>
              ) : (
                visible.map((c) => {
                  const on = checked.has(c.name);
                  const id = `assign-${c.id}`;
                  return (
                    <TableRow
                      key={c.name}
                      data-state={on ? "selected" : undefined}
                      className="cursor-pointer"
                      onClick={(e) => {
                        if ((e.target as Element).closest("button, label")) return;
                        toggle(c.name, !on);
                      }}
                    >
                      <TableCell className="pl-3">
                        <Checkbox
                          id={id}
                          checked={on}
                          onCheckedChange={(v) => toggle(c.name, v === true)}
                        />
                      </TableCell>
                      <TableCell className="min-w-0">
                        <label
                          htmlFor={id}
                          className="block cursor-pointer truncate font-mono text-xs text-foreground"
                          title={c.name}
                        >
                          {c.name}
                        </label>
                      </TableCell>
                      <TableCell className="hidden min-w-0 sm:table-cell">
                        <span className="block truncate text-xs text-muted-foreground" title={c.image}>
                          {c.image}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot status={containerStatus(c)} className="size-2" />
                          <span className="truncate">{containerStateLabel(c)}</span>
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
      <CardFooter className="justify-between gap-3">
        <span className="text-xs text-muted-foreground tabular-nums">
          {checked.size} selected
        </span>
        <Button
          className="h-8 max-md:h-11"
          onClick={() => void save()}
          disabled={saving || !dirty}
        >
          {saving ? <Spinner /> : null}
          Save containers
        </Button>
      </CardFooter>
    </Card>
  );
}
