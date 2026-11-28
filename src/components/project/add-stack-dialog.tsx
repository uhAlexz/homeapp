"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft } from "@/components/icons";
import { Spinner } from "@/components/projects/parts";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { apiFetch, useBeforeUnload } from "@/lib/api-client";
import { parseCompose } from "@/lib/compose/parse";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { StackView } from "@/lib/stacks/service";
import { cn } from "@/lib/utils";
import { ChoiceCard } from "./choice-card";
import {
  ComposeEditor,
  lineFromMessage,
  STARTER_COMPOSE,
  useComposeValidation,
  type ComposeIssue,
} from "./compose-editor";
import { GitSourceForm } from "./git/git-source-form";
import { useProject } from "./project-context";
import { deploymentHref, ErrorCallout, projectHref } from "./shared";

export type AddStackStep = "choose" | "editor" | "local" | "git";

const CONTROL = "h-9 max-md:h-11";
const FIELD = "space-y-2";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";

interface FieldError {
  message: string;
  hint?: string;
}

/** Turn a server compose error (field "compose") into an editor issue with a line when possible. */
export function composeIssueFromServer(
  out: { error: string; hint?: string; data?: unknown },
  text: string,
): ComposeIssue {
  const data = (out.data ?? {}) as { line?: unknown; column?: unknown };
  let line = typeof data.line === "number" ? data.line : lineFromMessage(out.error);
  let column = typeof data.column === "number" ? data.column : undefined;
  if (!line) {
    const local = parseCompose(text);
    if (!local.ok) {
      line = local.error.line;
      column = local.error.column;
    }
  }
  return { message: out.error, hint: out.hint, ...(line ? { line } : {}), ...(column ? { column } : {}) };
}

/**
 * "Add stack" dialog: pick a source, then write a compose file (validated live, server errors
 * mapped to lines), point at an existing file, or deploy from a Git repository
 * (GitSourceForm). Templates go to /templates?project=<slug>.
 */
export function AddStackDialog({
  open,
  onOpenChange,
  initialStep = "choose",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialStep?: AddStackStep;
}) {
  const [dirty, setDirty] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useBeforeUnload(open && dirty);

  function requestClose(next: boolean) {
    if (next) {
      onOpenChange(true);
      return;
    }
    if (dirty) setConfirmOpen(true);
    else onOpenChange(false);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={requestClose}>
        <DialogContent
          data-testid="add-stack-dialog"
          // Wider while the compose editor is showing (EditorForm carries data-wide).
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl sm:has-[[data-wide]]:max-w-3xl"
        >
          {/* DialogContent only mounts while open, so every open starts fresh at `initialStep`. */}
          <AddStackBody
            initialStep={initialStep}
            onDirtyChange={setDirty}
            onDone={() => {
              setDirty(false);
              onOpenChange(false);
            }}
            onCancel={() => requestClose(false)}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this stack?</AlertDialogTitle>
            <AlertDialogDescription>
              The compose file you wrote hasn&apos;t been saved. Closing now throws it away.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false);
                setDirty(false);
                onOpenChange(false);
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function AddStackBody({
  initialStep,
  onDirtyChange,
  onDone,
  onCancel,
}: {
  initialStep: AddStackStep;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { detail } = useProject();
  const slug = detail.project.slug;
  const [step, setStep] = useState<AddStackStep>(initialStep);

  if (step === "editor") return <EditorForm onBack={() => setStep("choose")} onDirtyChange={onDirtyChange} onDone={onDone} />;
  if (step === "local") return <LocalForm onBack={() => setStep("choose")} onDone={onDone} />;
  if (step === "git") return <GitStep onBack={() => setStep("choose")} onDirtyChange={onDirtyChange} onDone={onDone} />;

  return (
    <div className="grid gap-5">
      <DialogHeader>
        <DialogTitle>Add a stack</DialogTitle>
        <DialogDescription>
          A stack is one compose project. Pick where its compose file comes from.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <ChoiceCard choice="editor" onSelect={() => setStep("editor")} data-testid="add-stack-choice-editor" />
        <ChoiceCard
          choice="template"
          href={`/templates?project=${encodeURIComponent(slug)}`}
          data-testid="add-stack-choice-template"
        />
        <ChoiceCard choice="local" onSelect={() => setStep("local")} data-testid="add-stack-choice-local" />
        <ChoiceCard choice="git" onSelect={() => setStep("git")} data-testid="add-stack-choice-git" />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className={CONTROL} onClick={onCancel}>
          Cancel
        </Button>
      </DialogFooter>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Write a compose file
// ---------------------------------------------------------------------------

function EditorForm({
  onBack,
  onDirtyChange,
  onDone,
}: {
  onBack: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const { detail, refresh } = useProject();
  const router = useRouter();
  const [name, setName] = useState("");
  const [text, setText] = useState(STARTER_COMPOSE);
  const [deploy, setDeploy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [composeIssue, setComposeIssue] = useState<ComposeIssue | null>(null);
  const [nameError, setNameError] = useState<FieldError | null>(null);
  const [formError, setFormError] = useState<FieldError | null>(null);
  const live = useComposeValidation(text);
  const isFirst = detail.stacks.length === 0;

  const dirty = text !== STARTER_COMPOSE || name.trim() !== "";
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const check = parseCompose(text);
    if (!check.ok) {
      setComposeIssue(check.error);
      return;
    }
    setSaving(true);
    setComposeIssue(null);
    setNameError(null);
    setFormError(null);
    const out = await apiFetch<{ stack: StackView; deployment: DeploymentView | null }>(
      `/api/projects/${encodeURIComponent(detail.project.id)}/stacks`,
      { json: { source: "inline", compose: text, deploy, ...(name.trim() ? { name: name.trim() } : {}) } },
    );
    setSaving(false);
    if (out.ok) {
      const { stack, deployment } = out.data;
      onDirtyChange(false);
      toast.success(deployment ? `Added ${stack.name}. Deploying now.` : `Added ${stack.name}`);
      onDone();
      await refresh();
      router.push(deployment ? deploymentHref(detail.project.slug, deployment.id) : `${projectHref(detail.project.slug, "containers")}#stack-${stack.slug}`);
      return;
    }
    if (out.status === 401) return;
    if (out.field === "compose" || out.code === "invalid_compose") {
      setComposeIssue(composeIssueFromServer(out, text));
    } else if (out.field === "name") {
      setNameError({ message: out.error, hint: out.hint });
    } else {
      setFormError({ message: out.error, hint: out.hint ?? "Check the compose file and try again." });
      requestAnimationFrame(() => document.getElementById("add-stack-error")?.focus());
    }
  }

  const validation = composeIssue ? { ok: false, error: composeIssue } : live;

  return (
    <form onSubmit={(e) => void submit(e)} className="grid min-w-0 gap-5" noValidate data-testid="add-stack-editor" data-wide="">
      <DialogHeader>
        <DialogTitle>Write a compose file</DialogTitle>
        <DialogDescription>
          Home saves it inside its data folder{isFirst ? " as this project's first stack" : ""} and runs{" "}
          <code className="font-mono text-xs">docker compose up</code> for you.
        </DialogDescription>
      </DialogHeader>

      <div className={FIELD}>
        <Label htmlFor="stack-name">
          Stack name <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id="stack-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
          placeholder="main"
          maxLength={60}
          className={CONTROL}
          autoComplete="off"
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? "stack-name-error" : "stack-name-help"}
        />
        {nameError ? (
          <p id="stack-name-error" className={ERROR}>
            {nameError.message} {nameError.hint ? <span className="text-muted-foreground">{nameError.hint}</span> : null}
          </p>
        ) : (
          <p id="stack-name-help" className={HELP}>
            Defaults to &ldquo;main&rdquo;. Used in the compose project name.
          </p>
        )}
      </div>

      <div className={FIELD}>
        <Label htmlFor="stack-compose">Compose file</Label>
        <ComposeEditor
          id="stack-compose"
          value={text}
          onChange={(v) => {
            setText(v);
            setComposeIssue(null);
            setFormError(null);
          }}
          validation={validation}
          height="min(22rem, 50dvh)"
          data-testid="add-stack-compose"
        />
      </div>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="space-y-0.5">
          <Label htmlFor="stack-deploy" className="cursor-pointer">
            Deploy now
          </Label>
          <p className={HELP}>Pull images and start the containers right after saving.</p>
        </div>
        <Switch id="stack-deploy" checked={deploy} onCheckedChange={setDeploy} />
      </div>

      {formError ? <ErrorCallout id="add-stack-error" message={formError.message} hint={formError.hint} /> : null}

      <DialogFooter className="sm:justify-between">
        <Button type="button" variant="ghost" className={cn(CONTROL, "gap-1.5")} onClick={onBack} disabled={saving}>
          <ArrowLeft size={14} aria-hidden />
          Back
        </Button>
        <Button
          type="submit"
          className={CONTROL}
          disabled={saving || !live.ok}
          data-testid="add-stack-submit"
        >
          {saving ? <Spinner /> : null}
          {deploy ? "Create and deploy" : "Create stack"}
        </Button>
      </DialogFooter>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Existing compose file
// ---------------------------------------------------------------------------

function LocalForm({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const { detail, refresh } = useProject();
  const router = useRouter();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [pathError, setPathError] = useState<FieldError | null>(null);
  const [formError, setFormError] = useState<FieldError | null>(null);
  const pathRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || !path.trim()) return;
    setSaving(true);
    setPathError(null);
    setFormError(null);
    const out = await apiFetch<{ stack: StackView }>(`/api/projects/${encodeURIComponent(detail.project.id)}/stacks`, {
      json: { source: "local", composePath: path.trim(), ...(name.trim() ? { name: name.trim() } : {}) },
    });
    setSaving(false);
    if (out.ok) {
      toast.success(`Added ${out.data.stack.name}`, {
        description: "Home now tracks its containers. Use Start or Redeploy to run it from here.",
      });
      onDone();
      await refresh();
      router.push(`${projectHref(detail.project.slug, "containers")}#stack-${out.data.stack.slug}`);
      return;
    }
    if (out.status === 401) return;
    if (out.status === 400 || out.status === 409 || out.field === "composePath" || out.field === "composeProject") {
      setPathError({
        message: out.error,
        hint:
          out.hint ??
          (out.status === 409
            ? "Each compose project can belong to one stack. Remove it from the other project first."
            : "Use the absolute path to the compose file on the machine running Home."),
      });
      requestAnimationFrame(() => pathRef.current?.focus());
    } else {
      setFormError({ message: out.error, hint: out.hint ?? "Try again in a moment." });
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-5" noValidate data-testid="add-stack-local">
      <DialogHeader>
        <DialogTitle>Use an existing compose file</DialogTitle>
        <DialogDescription>
          Home reads the file where it is and never deletes it. Containers with its compose project label join this
          project.
        </DialogDescription>
      </DialogHeader>

      <div className={FIELD}>
        <Label htmlFor="stack-path">Compose file path</Label>
        <Input
          ref={pathRef}
          id="stack-path"
          value={path}
          onChange={(e) => {
            setPath(e.target.value);
            setPathError(null);
            setFormError(null);
          }}
          placeholder="/opt/stacks/media/compose.yaml"
          className={cn(CONTROL, "font-mono text-[13px]")}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          aria-invalid={pathError ? true : undefined}
          aria-describedby={pathError ? "stack-path-error stack-path-help" : "stack-path-help"}
          data-testid="add-stack-path"
        />
        {pathError ? (
          <div id="stack-path-error" className="space-y-0.5">
            <p className={ERROR}>{pathError.message}</p>
            {pathError.hint ? <p className={HELP}>{pathError.hint}</p> : null}
          </div>
        ) : null}
        <p id="stack-path-help" className={HELP}>
          Absolute path to a compose.yaml, compose.yml, docker-compose.yaml or docker-compose.yml.
        </p>
      </div>

      <div className={FIELD}>
        <Label htmlFor="stack-local-name">
          Stack name <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id="stack-local-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Defaults to the compose project name"
          maxLength={60}
          className={CONTROL}
          autoComplete="off"
        />
      </div>

      {formError ? <ErrorCallout message={formError.message} hint={formError.hint} /> : null}

      <DialogFooter className="sm:justify-between">
        <Button type="button" variant="ghost" className={cn(CONTROL, "gap-1.5")} onClick={onBack} disabled={saving}>
          <ArrowLeft size={14} aria-hidden />
          Back
        </Button>
        <Button type="submit" className={CONTROL} disabled={saving || !path.trim()} data-testid="add-stack-submit">
          {saving ? <Spinner /> : null}
          Add stack
        </Button>
      </DialogFooter>
    </form>
  );
}

// ---------------------------------------------------------------------------
// From a git repository
// ---------------------------------------------------------------------------

function GitStep({
  onBack,
  onDirtyChange,
  onDone,
}: {
  onBack: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const { detail, refresh } = useProject();
  const router = useRouter();
  return (
    <GitSourceForm
      projectId={detail.project.id}
      onBack={onBack}
      onDirtyChange={onDirtyChange}
      heading={
        <DialogHeader>
          <DialogTitle>Deploy from Git</DialogTitle>
          <DialogDescription>
            Pick a repository and a compose file inside it. Home clones the repository and can redeploy on every
            push.
          </DialogDescription>
        </DialogHeader>
      }
      onDone={async (stack, deployment) => {
        onDone();
        toast.success(deployment ? `Added ${stack.name}. Deploying now.` : `Added ${stack.name}`);
        await refresh();
        router.push(
          deployment
            ? deploymentHref(detail.project.slug, deployment.id)
            : `${projectHref(detail.project.slug, "containers")}#stack-${stack.slug}`,
        );
      }}
    />
  );
}
