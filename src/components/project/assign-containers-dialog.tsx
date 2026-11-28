"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Search } from "@/components/icons";
import { Spinner } from "@/components/projects/parts";
import { containerStateLabel, containerStatus } from "@/components/projects/shared";
import { StatusDot } from "@/components/status-dot";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, useBeforeUnload } from "@/lib/api-client";
import type { ContainerSummary } from "@/lib/docker/types";
import type { ProjectsOverview } from "@/lib/projects/service";
import { useProject } from "./project-context";
import { ErrorCallout, otherContainers } from "./shared";

interface Row {
  container: ContainerSummary;
  /** Name of the group it shows up in today (null when it's in this project or ungrouped). */
  currentGroup: string | null;
}

/**
 * Manual container membership (the old "folder" behaviour): pick any containers on this host by
 * name. Containers already owned by this project's stacks aren't listed (they're in already).
 */
export function AssignContainersDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl" data-testid="assign-containers-dialog">
        {/* DialogContent only mounts while open: each open fetches fresh and starts from the saved set. */}
        <AssignBody onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function AssignBody({ onClose }: { onClose: () => void }) {
  const { detail, refresh } = useProject();
  const projectId = detail.project.id;
  // Snapshot at open: the 5s poll must not move the baseline under the user's edits.
  const [initial] = useState(() => new Set(otherContainers(detail).map((c) => c.name)));
  const [checked, setChecked] = useState<Set<string>>(() => new Set(initial));
  const [rows, setRows] = useState<Row[] | null>(null);
  const [loadError, setLoadError] = useState<{ message: string; hint?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ message: string; hint?: string } | null>(null);

  // A string key so the 5s project poll doesn't refetch the host's containers.
  const stackKey = detail.stacks.map((s) => s.composeProject).join("\n");

  useEffect(() => {
    let cancelled = false;
    const stackProjects = new Set(stackKey ? stackKey.split("\n") : []);
    void apiFetch<ProjectsOverview>("/api/projects").then((out) => {
      if (cancelled) return;
      if (!out.ok) {
        if (out.status !== 401) setLoadError({ message: out.error, hint: out.hint });
        return;
      }
      const byName = new Map<string, Row>();
      for (const g of out.data.groups) {
        for (const c of g.containers) {
          if (byName.has(c.name)) continue;
          if (c.composeProject && stackProjects.has(c.composeProject)) continue;
          const inThis = g.projectId === projectId;
          byName.set(c.name, { container: c, currentGroup: inThis || g.kind === "ungrouped" ? null : g.name });
        }
      }
      setRows([...byName.values()].sort((a, b) => a.container.name.localeCompare(b.container.name)));
      setLoadError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, stackKey, attempt]);

  const dirty = checked.size !== initial.size || [...checked].some((n) => !initial.has(n));
  useBeforeUnload(dirty);

  const q = query.trim().toLowerCase();
  const visible = (rows ?? []).filter(
    (r) => !q || r.container.name.toLowerCase().includes(q) || r.container.image.toLowerCase().includes(q),
  );

  function toggle(name: string, on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  async function save() {
    if (saving || !dirty) return;
    setSaving(true);
    setSaveError(null);
    const out = await apiFetch<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/containers`, {
      method: "PUT",
      json: { containerNames: [...checked] },
    });
    setSaving(false);
    if (out.ok) {
      toast.success(`Updated containers in ${detail.project.name}`);
      await refresh();
      onClose();
      return;
    }
    if (out.status === 401) return;
    setSaveError({
      message: out.error,
      hint: out.hint ?? "A container may have been removed. Reopen this dialog to see the current list.",
    });
  }

  return (
    <div className="grid min-w-0 gap-4">
      <DialogHeader>
        <DialogTitle>Assign containers</DialogTitle>
        <DialogDescription>
          Add containers that aren&apos;t part of a stack. Membership follows the container name, so it survives
          recreates, and it takes precedence over other projects.
        </DialogDescription>
      </DialogHeader>

      <InputGroup className="h-9 max-md:h-11">
        <InputGroupInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter containers…"
          aria-label="Filter containers"
          autoComplete="off"
        />
        <InputGroupAddon align="inline-end">
          <Search size={16} aria-hidden />
        </InputGroupAddon>
      </InputGroup>

      {loadError ? (
        <ErrorCallout
          title="Couldn't load the containers on this host"
          message={loadError.message}
          hint={loadError.hint ?? "Check that Docker is reachable, then try again."}
          action={
            <Button variant="outline" size="sm" className="h-7 max-md:h-11" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          }
        />
      ) : rows === null ? (
        <div className="space-y-1.5" aria-busy="true">
          <span className="sr-only">Loading containers</span>
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full rounded-md" />
          ))}
        </div>
      ) : (
        <ul
          className="max-h-[min(20rem,45dvh)] divide-y divide-border overflow-y-auto rounded-lg border border-border"
          aria-label="Containers"
        >
          {visible.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              {rows.length === 0 ? "No other containers on this host." : "Nothing matches."}
            </li>
          ) : (
            visible.map(({ container: c, currentGroup }) => {
              const id = `assign-${c.id}`;
              const on = checked.has(c.name);
              return (
                <li key={c.name} className="flex min-w-0 items-center gap-3 px-3 py-2 max-md:min-h-11">
                  <Checkbox id={id} checked={on} onCheckedChange={(v) => toggle(c.name, v === true)} />
                  <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                    <span className="block truncate font-mono text-xs text-foreground">{c.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{c.image}</span>
                    {currentGroup ? (
                      <span className="block truncate text-xs text-muted-foreground">Now in {currentGroup}</span>
                    ) : null}
                  </label>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground max-sm:hidden">
                    <StatusDot status={containerStatus(c)} className="size-2" />
                    {containerStateLabel(c)}
                  </span>
                </li>
              );
            })
          )}
        </ul>
      )}

      {saveError ? <ErrorCallout message={saveError.message} hint={saveError.hint} /> : null}

      <DialogFooter className="items-center sm:justify-between">
        <span className="text-xs text-muted-foreground tabular-nums">
          {checked.size === 1 ? "1 container selected" : `${checked.size} containers selected`}
        </span>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="outline" className="h-9 max-md:h-11" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className="h-9 max-md:h-11" onClick={() => void save()} disabled={saving || !dirty} data-testid="assign-containers-save">
            {saving ? <Spinner /> : null}
            Save
          </Button>
        </div>
      </DialogFooter>
    </div>
  );
}
