"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { Download, More, Restart, Trash, Warning } from "@/components/icons";
import { Spinner } from "@/components/projects/parts";
import { StatusDot } from "@/components/status-dot";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api-client";
import type { BackupView, RestoreMode, RestoreState } from "@/lib/backups/types";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { formatAbsolute, formatDuration, formatRelative, toastApiError, useNow } from "./tab-shared";

/** Status cell: spinner + phase while queued/running, dot + error hint after. */
function BackupStatus({ backup }: { backup: BackupView }) {
  if (backup.status === "queued" || backup.status === "running") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm">
        <Spinner size={12} />
        <span className="truncate">{backup.progress?.phase ?? (backup.status === "queued" ? "Queued" : "Running")}</span>
      </span>
    );
  }
  if (backup.status === "success") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm">
        <StatusDot status="running" label="Finished" />
        Finished
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-sm" title={backup.error?.hint ?? backup.error?.message}>
      <StatusDot status="degraded" label="Failed" />
      Failed
    </span>
  );
}

/** Small second line under the status: restore progress / outcome. */
function RestoreLine({ restore }: { restore: RestoreState }) {
  if (restore.status === "running") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner size={10} />
        Restoring — {restore.progress?.phase ?? "in progress"}
      </span>
    );
  }
  if (restore.status === "failed") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-destructive" title={restore.error?.hint ?? restore.error?.message}>
        <Warning size={11} aria-hidden />
        Restore failed
      </span>
    );
  }
  return <span className="text-xs text-muted-foreground">Restored</span>;
}

/**
 * Backups table with row actions. Download streams the archive; Restore opens
 * a confirm dialog (mode + type the stack name); Delete removes row + file.
 * `onChanged` reloads the list.
 */
export function BackupsTable({ backups, onChanged }: { backups: BackupView[]; onChanged: () => void }) {
  const [restoreTarget, setRestoreTarget] = useState<BackupView | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const now = useNow(30_000);

  async function remove() {
    if (!deleteTarget) return;
    setDeleting(true);
    const out = await apiFetch(`/api/backups/${encodeURIComponent(deleteTarget.id)}`, { method: "DELETE" });
    setDeleting(false);
    if (!out.ok) {
      toastApiError(out, "Couldn't delete the backup.");
      return;
    }
    toast.success("Backup deleted");
    setDeleteTarget(null);
    onChanged();
  }

  return (
    <>
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead className="hidden sm:table-cell">Stack</TableHead>
              <TableHead className="hidden md:table-cell">Contents</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead className="hidden text-right lg:table-cell">Duration</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {backups.map((b) => (
              <TableRow key={b.id} data-testid={`backup-row-${b.id}`}>
                <TableCell className="whitespace-nowrap">
                  <time dateTime={b.startedAt} title={formatAbsolute(b.startedAt)} className="text-sm">
                    {formatRelative(b.startedAt, now)}
                  </time>
                  <Badge variant={b.trigger === "schedule" ? "secondary" : "outline"} className="ml-2 font-normal">
                    {b.trigger === "schedule" ? "Schedule" : "Manual"}
                  </Badge>
                </TableCell>
                <TableCell className="hidden sm:table-cell">{b.stackName ?? "Deleted stack"}</TableCell>
                <TableCell className="hidden max-w-48 md:table-cell">
                  <span className="block truncate text-sm" title={b.volumes.join(", ")}>
                    {b.volumes.length > 0 ? b.volumes.join(", ") : "No volumes"}
                    {b.includeFiles ? <span className="text-muted-foreground"> + files</span> : null}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {b.bytes !== null ? formatBytes(b.bytes) : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="hidden text-right text-muted-foreground tabular-nums lg:table-cell">
                  {b.durationMs !== null ? formatDuration(b.durationMs) : "—"}
                </TableCell>
                <TableCell>
                  <div className="space-y-0.5">
                    <BackupStatus backup={b} />
                    {b.status === "failed" && b.error ? (
                      <p className="max-w-52 truncate text-xs text-destructive" title={b.error.hint ?? b.error.message}>
                        {b.error.message}
                      </p>
                    ) : null}
                    {b.restore ? <RestoreLine restore={b.restore} /> : null}
                  </div>
                </TableCell>
                <TableCell>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="max-md:size-11"
                        aria-label="Backup actions"
                        data-testid={`backup-more-${b.id}`}
                      >
                        <More size={16} aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {b.status === "success" ? (
                        <DropdownMenuItem asChild data-testid={`backup-download-${b.id}`}>
                          <a href={`/api/backups/${encodeURIComponent(b.id)}/download`}>
                            <Download size={14} aria-hidden />
                            Download
                          </a>
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem disabled data-testid={`backup-download-${b.id}`}>
                          <Download size={14} aria-hidden />
                          Download
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        disabled={b.status !== "success" || !b.stackName || b.restore?.status === "running"}
                        onSelect={() => setRestoreTarget(b)}
                        data-testid={`backup-restore-${b.id}`}
                      >
                        <Restart size={14} aria-hidden />
                        Restore…
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setDeleteTarget(b)} data-testid={`backup-delete-${b.id}`}>
                        <Trash size={14} aria-hidden />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <RestoreDialog backup={restoreTarget} onOpenChange={(open) => !open && setRestoreTarget(null)} onStarted={onChanged} />

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && !deleting && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this backup?</AlertDialogTitle>
            <AlertDialogDescription>
              The archive
              {deleteTarget?.path ? (
                <>
                  {" "}
                  <code className="rounded bg-muted px-1 font-mono text-xs">{deleteTarget.path.split("/").pop()}</code>
                </>
              ) : (
                ""
              )}{" "}
              is removed from the backup folder for good. The stack keeps running.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
              data-testid="backup-delete-confirm"
            >
              {deleting ? <Spinner /> : null}
              Delete backup
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const RESTORE_MODES: Record<RestoreMode, { title: string; description: string }> = {
  replace: {
    title: "Replace",
    description: "Volumes are emptied, then the backup is unpacked. Anything added since is lost.",
  },
  merge: {
    title: "Merge",
    description: "Files are unpacked over the current data. Matching files are replaced; the rest stays.",
  },
};

function ModeOption({
  mode,
  selected,
  onSelect,
}: {
  mode: RestoreMode;
  selected: boolean;
  onSelect: () => void;
}) {
  const meta = RESTORE_MODES[mode];
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      data-testid={`restore-mode-${mode}`}
      className={cn(
        "group relative flex w-full items-start gap-3 rounded-xl border bg-card p-3 text-left outline-none transition-colors duration-150 ease-standard focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
        selected ? "border-foreground/60 bg-accent/40" : "border-border hover:bg-accent/40",
      )}
    >
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block text-sm font-medium text-foreground">{meta.title}</span>
        <span className="block text-xs text-muted-foreground">{meta.description}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border",
          selected ? "border-foreground bg-foreground" : "border-input",
        )}
      >
        {selected ? <span className="size-1.5 rounded-full bg-background" /> : null}
      </span>
    </button>
  );
}

/** Restore confirm: mode choice + "type the stack name" like the danger zone. */
function RestoreDialog({
  backup,
  onOpenChange,
  onStarted,
}: {
  backup: BackupView | null;
  onOpenChange: (open: boolean) => void;
  onStarted: () => void;
}) {
  const uid = useId();
  const [mode, setMode] = useState<RestoreMode>("replace");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);

  // Reset the form whenever a (different) backup is targeted.
  const key = backup?.id ?? "";
  const [lastKey, setLastKey] = useState(key);
  if (key !== lastKey) {
    setLastKey(key);
    setMode("replace");
    setConfirm("");
    setError(null);
    setBusy(false);
  }

  const stackName = backup?.stackName ?? "";
  const ready = confirm.trim() === stackName && stackName.length > 0;

  async function submit() {
    if (!backup || !ready || busy) return;
    setBusy(true);
    setError(null);
    const out = await apiFetch<{ restore: RestoreState }>(`/api/backups/${encodeURIComponent(backup.id)}/restore`, {
      json: { mode, confirm: true },
    });
    setBusy(false);
    if (!out.ok) {
      if (out.status === 401) return;
      setError({ message: out.error, hint: out.hint });
      return;
    }
    toast.success(`Restoring ${stackName}`, { description: "The stack's containers pause while the backup is unpacked." });
    onOpenChange(false);
    onStarted();
  }

  return (
    <AlertDialog open={backup !== null} onOpenChange={(open) => !open && !busy && onOpenChange(false)}>
      <AlertDialogContent data-testid="restore-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Restore {stackName}?</AlertDialogTitle>
          <AlertDialogDescription>
            The stack&apos;s containers stop while the archive is unpacked, then start again.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div role="radiogroup" aria-label="Restore mode" className="grid gap-2">
          {(Object.keys(RESTORE_MODES) as RestoreMode[]).map((m) => (
            <ModeOption key={m} mode={m} selected={mode === m} onSelect={() => setMode(m)} />
          ))}
        </div>

        <p className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-muted-foreground">
          <Warning size={14} aria-hidden className="mt-0.5 shrink-0 text-destructive" />
          Restoring changes live data. Create a fresh backup first if you might need the current state.
        </p>

        <div className="grid gap-1.5">
          <Label htmlFor={`${uid}-confirm`}>
            Type <span className="font-semibold text-foreground">{stackName}</span> to confirm
          </Label>
          <Input
            id={`${uid}-confirm`}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder={stackName}
            autoComplete="off"
            className="max-md:h-11"
            data-testid="restore-confirm-input"
          />
        </div>

        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error.message}
            {error.hint ? <span className="mt-0.5 block text-muted-foreground">{error.hint}</span> : null}
          </p>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!ready || busy}
            onClick={(e) => {
              e.preventDefault();
              void submit();
            }}
            data-testid="restore-confirm"
          >
            {busy ? <Spinner /> : null}
            Restore backup
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
