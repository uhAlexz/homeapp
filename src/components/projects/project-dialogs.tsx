"use client";

import { useRef, useState, type FormEvent } from "react";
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
import { apiFetch } from "./shared";

const CONTENT = "max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg";
const FIELD = "space-y-2";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";
const CONTROL = "h-9 max-md:h-11";

/** Subset of the POST /api/projects response (`{ project }`, 201). Group key = project id. */
export interface CreatedProject {
  id: string;
  name: string;
  /** URL segment of the new project page (`/projects/<slug>`). */
  slug?: string;
}

/** Focus after React has rendered the error (aria-invalid / alert) into the DOM. */
function focusSoon(el: { current: HTMLElement | null }) {
  requestAnimationFrame(() => el.current?.focus());
}

// ---------------------------------------------------------------------------
// Import compose file
// ---------------------------------------------------------------------------

export function ImportComposeDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the dialog closed; the parent refreshes and opens the new project. */
  onCreated: (project: CreatedProject) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={CONTENT}>
        {/* Mounted only while open, so every open starts with empty fields. */}
        <ImportComposeForm onCancel={() => onOpenChange(false)} onCreated={onCreated} />
      </DialogContent>
    </Dialog>
  );
}

function ImportComposeForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (project: CreatedProject) => void;
}) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  /** Problems with the compose path itself (400/409): shown under the field. */
  const [pathError, setPathError] = useState<string | null>(null);
  /** Anything else (offline, server error): shown as an alert above the buttons. */
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pathRef = useRef<HTMLInputElement>(null);
  const formErrorRef = useRef<HTMLDivElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!path.trim() || saving) return;
    setSaving(true);
    setPathError(null);
    setFormError(null);
    const out = await apiFetch<{ project: CreatedProject }>("/api/projects", {
      json: {
        type: "compose",
        composePath: path.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
      },
    });
    setSaving(false);
    if (out.ok) {
      toast.success(`Imported ${out.data.project.name}`);
      onCancel();
      onCreated(out.data.project);
      return;
    }
    if (out.status === 401) return; // apiFetch is already redirecting to /login
    if (out.status === 400 || out.status === 409) {
      setPathError(out.error);
      focusSoon(pathRef);
    } else {
      setFormError(out.error);
      focusSoon(formErrorRef);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-5" noValidate>
      <DialogHeader>
        <DialogTitle>Import compose file</DialogTitle>
        <DialogDescription>
          Point Home at a compose file on this machine. Its containers join a new project.
        </DialogDescription>
      </DialogHeader>

      <div className={FIELD}>
        <Label htmlFor="import-path">Compose file path</Label>
        <Input
          ref={pathRef}
          id="import-path"
          value={path}
          onChange={(e) => {
            setPath(e.target.value);
            setPathError(null);
            setFormError(null);
          }}
          placeholder="/opt/stacks/media/compose.yaml…"
          className={`${CONTROL} font-mono text-[13px]`}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          aria-describedby={pathError ? "import-path-error import-path-help" : "import-path-help"}
          aria-invalid={pathError ? true : undefined}
          required
        />
        {pathError ? (
          <p id="import-path-error" className={ERROR}>
            {pathError}
          </p>
        ) : null}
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
          onChange={(e) => {
            setName(e.target.value);
            setFormError(null);
          }}
          placeholder="Media…"
          maxLength={60}
          className={CONTROL}
          aria-describedby="import-name-help"
        />
        <p id="import-name-help" className={HELP}>
          Defaults to the compose project name.
        </p>
      </div>

      {formError ? <FormError ref={formErrorRef}>{formError}</FormError> : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          className={CONTROL}
          onClick={onCancel}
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
  );
}

// ---------------------------------------------------------------------------
// New folder
// ---------------------------------------------------------------------------

export function NewFolderDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the dialog closed; the parent refreshes and opens the new folder. */
  onCreated: (project: CreatedProject) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={CONTENT}>
        {/* Mounted only while open, so every open starts with empty fields. */}
        <NewFolderForm onCancel={() => onOpenChange(false)} onCreated={onCreated} />
      </DialogContent>
    </Dialog>
  );
}

function NewFolderForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (project: CreatedProject) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  /** Validation problems with the name (400): shown under the field. */
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const formErrorRef = useRef<HTMLDivElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setNameError(null);
    setFormError(null);
    const out = await apiFetch<{ project: CreatedProject }>("/api/projects", {
      json: {
        type: "folder",
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        icon,
      },
    });
    setSaving(false);
    if (out.ok) {
      toast.success(`Created ${out.data.project.name}`);
      onCancel();
      onCreated(out.data.project);
      return;
    }
    if (out.status === 401) return; // apiFetch is already redirecting to /login
    if (out.status === 400) {
      setNameError(out.error);
      focusSoon(nameRef);
    } else {
      setFormError(out.error);
      focusSoon(formErrorRef);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-5" noValidate>
      <DialogHeader>
        <DialogTitle>New folder</DialogTitle>
        <DialogDescription>
          Group any containers under one name. Useful for utilities and one-off apps.
        </DialogDescription>
      </DialogHeader>

      <div className={FIELD}>
        <Label htmlFor="folder-name">Name</Label>
        <Input
          ref={nameRef}
          id="folder-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
            setFormError(null);
          }}
          placeholder="Utilities…"
          maxLength={60}
          className={CONTROL}
          autoFocus
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? "folder-name-error" : undefined}
          required
        />
        {nameError ? (
          <p id="folder-name-error" className={ERROR}>
            {nameError}
          </p>
        ) : null}
      </div>

      <div className={FIELD}>
        <Label htmlFor="folder-desc">
          Description <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          id="folder-desc"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            setFormError(null);
          }}
          maxLength={500}
          rows={2}
          placeholder="What runs here…"
          className="min-h-16 resize-none"
        />
      </div>

      <div className={FIELD}>
        <Label htmlFor="new-folder-icon-search">Icon</Label>
        <IconPicker value={icon} onChange={setIcon} idPrefix="new-folder" />
        <p className={HELP}>Automatic picks a logo from the containers you add.</p>
      </div>

      {formError ? <FormError ref={formErrorRef}>{formError}</FormError> : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          className={CONTROL}
          onClick={onCancel}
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
  );
}
