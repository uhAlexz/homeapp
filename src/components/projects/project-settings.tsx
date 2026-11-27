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
import { IconPicker } from "./icon-picker";
import { Spinner } from "./parts";
import { api, groupDescription, jsonInit } from "./shared";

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
    const out = await api<{ ok: boolean }>(`/api/projects/${g.projectId}`, { method: "DELETE" });
    setDeleting(false);
    onOpenChange(false);
    if (out.ok) {
      toast.success(`Deleted ${g.name}`);
      onDeleted();
    } else {
      toast.error(out.error);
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
}: {
  group: ProjectGroup;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const initialDescription = groupDescription(g);
  const [name, setName] = useState(g.name);
  const [description, setDescription] = useState(initialDescription ?? "");
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [icon, setIcon] = useState<string | null>(g.icon);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const dirty =
    name.trim() !== g.name ||
    icon !== g.icon ||
    (descriptionTouched && description.trim() !== (initialDescription ?? ""));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!g.projectId || !name.trim() || saving) return;
    setSaving(true);
    const out = await api<{ project: { name: string } }>(
      `/api/projects/${g.projectId}`,
      jsonInit("PATCH", {
        name: name.trim(),
        icon,
        // Only send the description once edited: the overview may not include the stored one.
        ...(descriptionTouched ? { description: description.trim() || null } : {}),
      }),
    );
    setSaving(false);
    if (out.ok) {
      toast.success("Project saved");
      setDescriptionTouched(false);
      onSaved();
    } else {
      toast.error(out.error);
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
                maxLength={60}
                className="h-9 max-md:h-11"
                required
              />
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
                maxLength={500}
                rows={2}
                className="min-h-16 resize-none"
                placeholder="What runs here"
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
              disabled={saving || !name.trim() || !dirty}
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
