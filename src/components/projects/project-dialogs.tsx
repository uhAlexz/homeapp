"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { IconPicker } from "./icon-picker";
import { FormError, Spinner } from "./parts";
import { api, jsonInit } from "./shared";

const CONTENT = "max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg";
const FIELD = "space-y-2";
const HELP = "text-xs text-muted-foreground";
const CONTROL = "h-9 max-md:h-11";

export function ImportComposeDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!path.trim() || saving) return;
    setSaving(true);
    setError(null);
    const out = await api<{ project: { id: string } }>(
      "/api/projects",
      jsonInit("POST", {
        type: "compose",
        composePath: path.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
      }),
    );
    setSaving(false);
    if (out.ok) {
      toast.success("Project imported");
      setPath("");
      setName("");
      onOpenChange(false);
      onDone();
    } else {
      setError(out.error);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) setError(null);
        onOpenChange(v);
      }}
    >
      <DialogContent className={CONTENT}>
        <form onSubmit={(e) => void submit(e)} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Import compose file</DialogTitle>
            <DialogDescription>
              Point Home at a compose file on this machine. Its containers join a new project.
            </DialogDescription>
          </DialogHeader>

          <div className={FIELD}>
            <Label htmlFor="import-path">Compose file path</Label>
            <Input
              id="import-path"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/opt/stacks/media/compose.yaml"
              className={`${CONTROL} font-mono text-[13px]`}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="import-path-help"
              aria-invalid={error ? true : undefined}
              required
            />
            <p id="import-path-help" className={HELP}>
              Absolute path to a compose.yaml, compose.yml, docker-compose.yaml or
              docker-compose.yml.
            </p>
          </div>

          <div className={FIELD}>
            <Label htmlFor="import-name">
              Name <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="import-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Media"
              maxLength={60}
              className={CONTROL}
              aria-describedby="import-name-help"
            />
            <p id="import-name-help" className={HELP}>
              Defaults to the compose project name.
            </p>
          </div>

          {error ? <FormError>{error}</FormError> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className={CONTROL}
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" className={CONTROL} disabled={saving || !path.trim()}>
              {saving ? <Spinner /> : null}
              Import
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewFolderDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setError(null);
    const out = await api<{ project: { id: string } }>(
      "/api/projects",
      jsonInit("POST", {
        type: "folder",
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        icon,
      }),
    );
    setSaving(false);
    if (out.ok) {
      toast.success("Folder created");
      setName("");
      setDescription("");
      setIcon(null);
      onOpenChange(false);
      onDone();
    } else {
      setError(out.error);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) setError(null);
        onOpenChange(v);
      }}
    >
      <DialogContent className={CONTENT}>
        <form onSubmit={(e) => void submit(e)} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>
              Group any containers under one name. Useful for utilities and one-off apps.
            </DialogDescription>
          </DialogHeader>

          <div className={FIELD}>
            <Label htmlFor="folder-name">Name</Label>
            <Input
              id="folder-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Utilities"
              maxLength={60}
              className={CONTROL}
              aria-invalid={error ? true : undefined}
              required
            />
          </div>

          <div className={FIELD}>
            <Label htmlFor="folder-desc">
              Description <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id="folder-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              rows={2}
              className="min-h-16 resize-none"
            />
          </div>

          <div className={FIELD}>
            <Label htmlFor="new-folder-icon-search">Icon</Label>
            <IconPicker value={icon} onChange={setIcon} idPrefix="new-folder" />
            <p className={HELP}>Automatic picks a logo from the containers you add.</p>
          </div>

          {error ? <FormError>{error}</FormError> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className={CONTROL}
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" className={CONTROL} disabled={saving || !name.trim()}>
              {saving ? <Spinner /> : null}
              Create folder
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
