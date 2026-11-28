"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { AppIcon } from "@/components/app-icon";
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
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectGroup } from "@/lib/docker/types";
import { cn } from "@/lib/utils";
import { IconPicker } from "./icon-picker";
import { Spinner, useReportDirty } from "./parts";
import { apiFetch, groupDescription, toastFailure } from "./shared";

const NAME_MAX = 60;
const DESCRIPTION_MAX = 500;

function Counter({ id, length, max }: { id: string; length: number; max: number }) {
  return (
    <p
      id={id}
      className={cn(
        "text-right text-xs tabular-nums text-muted-foreground",
        length >= max && "text-foreground",
      )}
    >
      <span className="sr-only">Characters used: </span>
      {length}/{max}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Delete confirmation (shared by the sheet's More menu and the danger zone)
// ---------------------------------------------------------------------------

export function DeleteProjectDialog({
  group: g,
  open,
  onOpenChange,
  onDeleted,
}: {
  group: ProjectGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    if (!g.projectId) return;
    setDeleting(true);
    const out = await apiFetch<{ ok: boolean }>(`/api/projects/${g.projectId}`, {
      method: "DELETE",
    });
    setDeleting(false);
    onOpenChange(false);
    if (out.ok) {
      toast.success(`Deleted ${g.name}`);
      onDeleted();
    } else {
      toastFailure(out, `Couldn't delete ${g.name}.`);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(v) => !deleting && onOpenChange(v)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {g.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the project from Home. Containers keep running and nothing is deleted
            from disk.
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
          >
            {deleting ? <Spinner /> : null}
            Delete project
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---------------------------------------------------------------------------
// Settings tab
// ---------------------------------------------------------------------------

export function ProjectSettings({
  group: g,
  onSaved,
  onDeleted,
  onDirtyChange,
}: {
  group: ProjectGroup;
  onSaved: () => void;
  onDeleted: () => void;
  /** Lifted to the sheet so closing / switching tabs can ask before discarding edits. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  // What the server has, updated locally on save so the form is clean before the next poll.
  const [baseline, setBaseline] = useState(() => ({
    name: g.name,
    description: groupDescription(g) ?? "",
    icon: g.icon,
  }));
  const [name, setName] = useState(g.name);
  const [description, setDescription] = useState(baseline.description);
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [icon, setIcon] = useState<string | null>(g.icon);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const nameEmpty = name.trim() === "";
  const dirty =
    name.trim() !== baseline.name ||
    icon !== baseline.icon ||
    (descriptionTouched && description.trim() !== baseline.description);
  useReportDirty(dirty, onDirtyChange);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!g.projectId || nameEmpty || !dirty || saving) return;
    setSaving(true);
    const next = { name: name.trim(), description: description.trim(), icon };
    const out = await apiFetch<{ project: { name: string } }>(`/api/projects/${g.projectId}`, {
      method: "PATCH",
      json: {
        name: next.name,
        icon,
        // Only send the description once edited: the overview may not include the stored one.
        ...(descriptionTouched ? { description: next.description || null } : {}),
      },
    });
    setSaving(false);
    if (out.ok) {
      toast.success("Project saved");
      setBaseline((prev) => ({
        name: next.name,
        icon: next.icon,
        description: descriptionTouched ? next.description : prev.description,
      }));
      setName(next.name);
      setDescriptionTouched(false);
      onSaved();
    } else {
      toastFailure(out, "Couldn't save the project.");
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <form onSubmit={(e) => void save(e)} className="contents">
          <CardHeader>
            <CardTitle className="text-sm">General</CardTitle>
            <CardDescription className="text-[13px]">
              How this project appears in Home. Docker is never changed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="project-rename">Name</Label>
              <Input
                id="project-rename"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={NAME_MAX}
                className="h-9 max-md:h-11"
                aria-invalid={nameEmpty || undefined}
                aria-describedby={
                  nameEmpty ? "project-rename-error project-rename-count" : "project-rename-count"
                }
              />
              <div className="flex items-start justify-between gap-3">
                {nameEmpty ? (
                  <p id="project-rename-error" className="text-xs text-destructive">
                    Name can&apos;t be empty
                  </p>
                ) : (
                  <span />
                )}
                <Counter id="project-rename-count" length={name.length} max={NAME_MAX} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="project-description">
                Description <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Textarea
                id="project-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setDescriptionTouched(true);
                }}
                maxLength={DESCRIPTION_MAX}
                rows={2}
                className="min-h-16 resize-none"
                placeholder="What runs here…"
                aria-describedby="project-description-count"
              />
              <Counter
                id="project-description-count"
                length={description.length}
                max={DESCRIPTION_MAX}
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <AppIcon group={{ name: name || g.name, icon, containers: g.containers }} size="md" />
                <div className="min-w-0">
                  <Label htmlFor="project-icon-search">Icon</Label>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Pick an app logo, or leave it on automatic to use the container images.
                  </p>
                </div>
              </div>
              <IconPicker value={icon} onChange={setIcon} idPrefix="project" />
            </div>
          </CardContent>
          <CardFooter className="justify-end gap-3">
            {dirty ? <span className="text-xs text-muted-foreground">Unsaved changes</span> : null}
            <Button
              type="submit"
              className="h-8 max-md:h-11"
              disabled={saving || nameEmpty || !dirty}
            >
              {saving ? <Spinner /> : null}
              Save changes
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card className="ring-destructive/30">
        <CardHeader>
          <CardTitle className="text-sm">Delete project</CardTitle>
          <CardDescription className="text-[13px]">
            Removes {g.name} from Home. Containers keep running and nothing is deleted from disk.
          </CardDescription>
        </CardHeader>
        <CardFooter className="justify-end">
          <Button
            variant="destructive"
            className="h-8 max-md:h-11"
            onClick={() => setDeleteOpen(true)}
          >
            Delete project
          </Button>
        </CardFooter>
      </Card>

      <DeleteProjectDialog
        group={g}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={onDeleted}
      />
    </div>
  );
}
