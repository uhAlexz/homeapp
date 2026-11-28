"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { Trash } from "@/components/icons";
import { FormError, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { apiFetch } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export type DeleteMode = "keep" | "down" | "volumes";

const MODES: { id: DeleteMode; title: string; description: string }[] = [
  {
    id: "keep",
    title: "Keep containers",
    description: "Only remove it from Home. Containers keep running and show up as detected.",
  },
  {
    id: "down",
    title: "Stop and remove containers",
    description: "Runs docker compose down. Named volumes and their data are kept.",
  },
  {
    id: "volumes",
    title: "Also remove volumes",
    description: "Runs docker compose down --volumes. The data in named volumes is deleted for good.",
  },
];

export function deleteOptions(mode: DeleteMode): { down: boolean; removeVolumes: boolean } {
  return { down: mode !== "keep", removeVolumes: mode === "volumes" };
}

/** Accessible radio list (no native inputs): arrow keys move, Space/Enter select. */
function ModeRadios({ value, onChange, disabled }: { value: DeleteMode; onChange: (m: DeleteMode) => void; disabled?: boolean }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const labelId = useId();

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const delta = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = (index + delta + MODES.length) % MODES.length;
    onChange(MODES[next].id);
    refs.current[next]?.focus();
  }

  return (
    <div className="grid gap-1.5">
      <span id={labelId} className="text-sm font-medium">
        What happens to the containers
      </span>
      <div role="radiogroup" aria-labelledby={labelId} className="grid gap-2">
        {MODES.map((m, i) => {
          const checked = value === m.id;
          return (
            <button
              key={m.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(m.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
              data-testid={`danger-mode-${m.id}`}
              className={cn(
                "flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 max-md:min-h-11",
                checked ? "border-foreground/40 bg-muted/60" : "border-border hover:bg-muted/40",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                  checked ? "border-foreground" : "border-muted-foreground/60",
                )}
              >
                {checked ? <span className="size-2 rounded-full bg-foreground" /> : null}
              </span>
              <span className="min-w-0 space-y-0.5">
                <span className={cn("block text-sm font-medium", m.id === "volumes" && "text-destructive")}>{m.title}</span>
                <span className="block text-xs text-muted-foreground">{m.description}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Typed-confirmation delete dialog shared by "Delete stack" and "Delete project".
 * `onConfirm` returns null on success or an error to show inline.
 */
function DeleteDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmName,
  submitLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmName: string;
  submitLabel: string;
  onConfirm: (mode: DeleteMode) => Promise<{ message: string; hint?: string } | null>;
}) {
  const [mode, setMode] = useState<DeleteMode>("keep");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const inputId = useId();
  const matches = typed.trim() === confirmName;

  function reset(next: boolean) {
    if (busy) return;
    if (!next) {
      setMode("keep");
      setTyped("");
      setError(null);
    }
    onOpenChange(next);
  }

  async function submit() {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    const err = await onConfirm(mode);
    setBusy(false);
    if (err) setError(err);
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogContent className="sm:max-w-md" data-testid="danger-dialog">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {error ? (
            <FormError>
              {error.message}
              {error.hint ? <span className="mt-0.5 block text-muted-foreground">{error.hint}</span> : null}
            </FormError>
          ) : null}
          <ModeRadios value={mode} onChange={setMode} disabled={busy} />
          <div className="grid gap-1.5">
            <Label htmlFor={inputId}>
              Type <span className="font-mono">{confirmName}</span> to confirm
            </Label>
            <Input
              id={inputId}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              className="max-md:h-11"
              data-testid="danger-confirm-input"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => reset(false)} disabled={busy} className="max-md:h-11">
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!matches || busy}
              className="max-md:h-11"
              data-testid="danger-confirm-submit"
            >
              {busy ? <Spinner /> : null}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DangerZone({
  project,
  stack,
  onStackDeleted,
}: {
  project: { id: string; name: string };
  /** Stack currently selected in the Advanced tab; null when the project has none. */
  stack: { id: string; name: string; managed: boolean } | null;
  onStackDeleted: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<"stack" | "project" | null>(null);

  async function deleteStack(mode: DeleteMode) {
    if (!stack) return null;
    const out = await apiFetch<{ ok: true; removedFiles: boolean }>(`/api/stacks/${encodeURIComponent(stack.id)}`, {
      method: "DELETE",
      json: deleteOptions(mode),
    });
    if (!out.ok) return out.status === 401 ? null : { message: out.error, hint: out.hint };
    setOpen(null);
    toast.success(`Deleted ${stack.name}`, {
      description:
        mode === "keep"
          ? "Its containers keep running."
          : mode === "volumes"
            ? "Containers and volumes were removed."
            : "Containers were removed; volumes were kept.",
    });
    onStackDeleted();
    return null;
  }

  async function deleteProject(mode: DeleteMode) {
    const out = await apiFetch<{ ok: true }>(`/api/projects/${encodeURIComponent(project.id)}`, {
      method: "DELETE",
      json: deleteOptions(mode),
    });
    if (!out.ok) return out.status === 401 ? null : { message: out.error, hint: out.hint };
    setOpen(null);
    toast.success(`Deleted ${project.name}`, {
      description: mode === "keep" ? "Its containers keep running and show up as detected." : undefined,
    });
    router.push("/projects");
    router.refresh();
    return null;
  }

  // The header's "Delete project" links to /advanced#danger-zone. The tab streams in after the
  // client navigation and the compose card above grows once its file loads, so the browser's own
  // hash scroll misses; scroll here, and keep the zone in view while the layout settles.
  useEffect(() => {
    if (window.location.hash !== "#danger-zone") return;
    const el = document.getElementById("danger-zone");
    if (!el) return;
    const scroll = () => el.scrollIntoView({ block: "start" });
    scroll();
    const observer = new ResizeObserver(scroll);
    if (el.parentElement) observer.observe(el.parentElement);
    const stop = window.setTimeout(() => observer.disconnect(), 1500);
    return () => {
      observer.disconnect();
      window.clearTimeout(stop);
    };
  }, []);

  return (
    <Card id="danger-zone" size="sm" className="ring-destructive/30 scroll-mt-20" data-testid="danger-zone">
      <CardHeader className="border-b">
        <CardTitle>Danger zone</CardTitle>
        <CardDescription>These actions can&apos;t be undone.</CardDescription>
      </CardHeader>
      <CardContent className="divide-y divide-border">
        {stack ? (
          <div className="flex flex-col gap-3 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-medium">Delete stack {stack.name}</p>
              <p className="text-sm text-muted-foreground">
                Removes the stack from this project
                {stack.managed ? " and deletes its files in Home's data folder" : ". Your compose file on disk is never deleted"}.
              </p>
            </div>
            <Button variant="destructive" className="shrink-0 max-md:h-11" onClick={() => setOpen("stack")} data-testid="danger-delete-stack">
              <Trash size={14} aria-hidden />
              Delete stack
            </Button>
          </div>
        ) : null}
        <div className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", stack ? "pt-4" : "")}>
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-medium">Delete project {project.name}</p>
            <p className="text-sm text-muted-foreground">Removes the project, all of its stacks, schedules and deployment history from Home.</p>
          </div>
          <Button variant="destructive" className="shrink-0 max-md:h-11" onClick={() => setOpen("project")} data-testid="danger-delete-project">
            <Trash size={14} aria-hidden />
            Delete project
          </Button>
        </div>
      </CardContent>

      {stack ? (
        <DeleteDialog
          key={`stack-${stack.id}`}
          open={open === "stack"}
          onOpenChange={(o) => setOpen(o ? "stack" : null)}
          title={`Delete ${stack.name}?`}
          description="Choose what happens to the stack's containers, then type its name."
          confirmName={stack.name}
          submitLabel="Delete stack"
          onConfirm={deleteStack}
        />
      ) : null}
      <DeleteDialog
        open={open === "project"}
        onOpenChange={(o) => setOpen(o ? "project" : null)}
        title={`Delete ${project.name}?`}
        description="Every stack in the project is deleted the same way. Choose what happens to the containers, then type the project name."
        confirmName={project.name}
        submitLabel="Delete project"
        onConfirm={deleteProject}
      />
    </Card>
  );
}
