"use client";

import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Volume, Warning } from "@/components/icons";
import { FormError, Spinner } from "@/components/projects/parts";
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
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import type { BackupView } from "@/lib/backups/types";
import type { StorageVolume } from "@/lib/storage/types";
import { sizeLabel, type StackOption } from "./tab-shared";

/**
 * "Back up now": pick a stack, which of its named volumes to archive (sizes
 * from the project's storage), whether to include the stack's files, and
 * whether to stop its containers for a consistent copy. Starts the backup
 * async (202) — the list polls for progress.
 */
export function BackupNowDialog({
  open,
  onOpenChange,
  projectId,
  stacks,
  volumes,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  stacks: StackOption[];
  /** All of the project's named volumes (filtered per stack inside). */
  volumes: StorageVolume[];
  onStarted: (backup: BackupView) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="backup-now-dialog">
        {open ? (
          <BackupNowForm
            projectId={projectId}
            stacks={stacks}
            volumes={volumes}
            onCancel={() => onOpenChange(false)}
            onStarted={(b) => {
              onStarted(b);
              onOpenChange(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function BackupNowForm({
  projectId,
  stacks,
  volumes,
  onCancel,
  onStarted,
}: {
  projectId: string;
  stacks: StackOption[];
  volumes: StorageVolume[];
  onCancel: () => void;
  onStarted: (backup: BackupView) => void;
}) {
  const uid = useId();
  const [stackId, setStackId] = useState<string>(stacks[0]?.id ?? "");
  const stackVolumes = volumes.filter((v) => v.stackId === stackId);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(stackVolumes.map((v) => v.name)));
  const [includeFiles, setIncludeFiles] = useState(true);
  const [stopContainers, setStopContainers] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<{ message: string; hint?: string } | null>(null);

  function pickStack(id: string) {
    setStackId(id);
    setSelected(new Set(volumes.filter((v) => v.stackId === id).map((v) => v.name)));
    setFormError(null);
  }

  function toggleVolume(name: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  const allChecked = stackVolumes.length > 0 && selected.size === stackVolumes.length;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!stackId) {
      setFormError({ message: "Pick a stack." });
      return;
    }
    if (selected.size === 0 && !includeFiles) {
      setFormError({ message: "Pick at least one volume, or turn on \"Include stack files\".", hint: "Otherwise there is nothing to back up." });
      return;
    }
    setFormError(null);
    setSaving(true);
    const out = await apiFetch<{ backup: BackupView }>(`/api/projects/${encodeURIComponent(projectId)}/backups`, {
      json: {
        stackId,
        volumes: allChecked ? "all" : stackVolumes.map((v) => v.name).filter((n) => selected.has(n)),
        includeFiles,
        stopContainers,
      },
    });
    setSaving(false);
    if (!out.ok) {
      if (out.status === 401) return;
      setFormError({ message: out.error, hint: out.hint });
      return;
    }
    const name = stacks.find((s) => s.id === stackId)?.name ?? "the stack";
    toast.success(`Backing up ${name}`, { description: "The archive appears below when it finishes." });
    onStarted(out.data.backup);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>Back up now</DialogTitle>
        <DialogDescription>
          Archive a stack&apos;s named volumes (and its files) to a compressed archive in Home&apos;s backup folder.
        </DialogDescription>
      </DialogHeader>

      {formError ? (
        <FormError>
          {formError.message}
          {formError.hint ? <span className="mt-0.5 block text-muted-foreground">{formError.hint}</span> : null}
        </FormError>
      ) : null}

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-stack`}>Stack</Label>
        <Select value={stackId} onValueChange={pickStack}>
          <SelectTrigger id={`${uid}-stack`} className="w-full max-md:h-11" data-testid="backup-stack">
            <SelectValue placeholder="Choose a stack" />
          </SelectTrigger>
          <SelectContent position="popper">
            {stacks.map((s) => (
              <SelectItem key={s.id} value={s.id} className="pointer-coarse:min-h-11">
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label id={`${uid}-volumes`}>Volumes</Label>
          {stackVolumes.length > 0 ? (
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              onClick={() => setSelected(allChecked ? new Set() : new Set(stackVolumes.map((v) => v.name)))}
            >
              {allChecked ? "Select none" : "Select all"}
            </button>
          ) : null}
        </div>
        {stackVolumes.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground">
            This stack has no named volumes. Only its files will be archived.
          </p>
        ) : (
          <ul aria-labelledby={`${uid}-volumes`} className="max-h-44 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {stackVolumes.map((v) => (
              <li key={v.name}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                  <Checkbox
                    checked={selected.has(v.name)}
                    onCheckedChange={(c) => toggleVolume(v.name, c === true)}
                    aria-label={`Back up volume ${v.name}`}
                    data-testid={`backup-volume-${v.name}`}
                  />
                  <Volume size={14} aria-hidden className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={v.name}>
                    {v.name}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{sizeLabel(v.size)}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="space-y-0.5">
          <Label htmlFor={`${uid}-files`}>Include stack files</Label>
          <p className="text-xs text-muted-foreground">Compose file, environment and anything else Home manages.</p>
        </div>
        <Switch id={`${uid}-files`} checked={includeFiles} onCheckedChange={setIncludeFiles} data-testid="backup-include-files" />
      </div>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="space-y-0.5">
          <Label htmlFor={`${uid}-stop`}>Stop containers first</Label>
          <p className="flex items-start gap-1 text-xs text-muted-foreground">
            <Warning size={12} aria-hidden className="mt-0.5 shrink-0" />
            A clean, consistent copy — but the stack is down while it archives.
          </p>
        </div>
        <Switch id={`${uid}-stop`} checked={stopContainers} onCheckedChange={setStopContainers} data-testid="backup-stop-containers" />
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} className="max-md:h-11">
          Cancel
        </Button>
        <Button type="submit" disabled={saving || !stackId} className="max-md:h-11" data-testid="backup-submit">
          {saving ? <Spinner /> : null}
          Start backup
        </Button>
      </DialogFooter>
    </form>
  );
}
