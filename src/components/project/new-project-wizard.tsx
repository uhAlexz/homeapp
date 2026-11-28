"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AppIcon } from "@/components/app-icon";
import { ArrowLeft, Check } from "@/components/icons";
import { PageBody, PageHeader } from "@/components/page-header";
import { IconPicker } from "@/components/projects/icon-picker";
import { Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, useBeforeUnload } from "@/lib/api-client";
import { parseCompose } from "@/lib/compose/parse";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { StackView } from "@/lib/stacks/service";
import { cn } from "@/lib/utils";
import { composeIssueFromServer } from "./add-stack-dialog";
import { ChoiceCard, radioGroupKeyDown, STACK_SOURCE_CHOICES, type StackSourceChoice } from "./choice-card";
import { ComposeEditor, STARTER_COMPOSE, useComposeValidation, type ComposeIssue } from "./compose-editor";
import { GitSourceForm, type GitSourceValues, type GitSubmitResult } from "./git/git-source-form";
import { deploymentHref, ErrorCallout, projectHref } from "./shared";

type Step = 1 | 2 | 3;

interface CreatedProject {
  id: string;
  name: string;
  slug: string;
}

interface FieldError {
  message: string;
  hint?: string;
}

const CONTROL = "h-9 max-md:h-11";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";
const CHOICES: StackSourceChoice[] = ["editor", "template", "local", "git", "empty"];
/** sessionStorage key: a compose file dropped on /projects is handed to this wizard. */
const COMPOSE_DROP_KEY = "home.composeDrop";

function looksAbsolute(p: string): boolean {
  return p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

/**
 * `/projects/new`: 1 Details (name, icon, description) → 2 First stack (compose editor, template,
 * existing file, Git, or empty) → 3 Review and deploy. Creates the project (and stack) in one
 * request where possible and lands on the live deployment log. For Git there is no review step:
 * GitSourceForm creates the project (once) and then the stack itself.
 */
export function NewProjectWizard({ initialCompose }: { initialCompose?: string }) {
  const router = useRouter();
  // `initialCompose` replaces the starter text (e.g. a dropped file in tests).
  const starterCompose = initialCompose ?? STARTER_COMPOSE;
  const [step, setStep] = useState<Step>(1);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [choice, setChoice] = useState<StackSourceChoice>("editor");
  const [compose, setCompose] = useState(starterCompose);
  const [composePath, setComposePath] = useState("");
  const [deploy, setDeploy] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [nameError, setNameError] = useState<FieldError | null>(null);
  const [detailsError, setDetailsError] = useState<FieldError | null>(null);
  const [composeIssue, setComposeIssue] = useState<ComposeIssue | null>(null);
  const [pathError, setPathError] = useState<FieldError | null>(null);
  const [formError, setFormError] = useState<FieldError | null>(null);
  const [gitDirty, setGitDirty] = useState(false);
  /** Project created by the git flow (kept so a failed stack-create can be retried). */
  const gitProject = useRef<CreatedProject | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const shownStep = useRef<Step>(1);
  const live = useComposeValidation(compose, { enabled: choice === "editor" });

  const dirty =
    !done &&
    (name.trim() !== "" ||
      description.trim() !== "" ||
      icon !== null ||
      compose !== starterCompose ||
      composePath.trim() !== "" ||
      gitDirty);
  useBeforeUnload(dirty);

  // Move focus to the step heading on step changes (not on first paint: the name field has autofocus).
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    headingRef.current?.focus();
  }, [step]);

  // A compose file dropped on /projects arrives via sessionStorage (the editor renders
  // STARTER_COMPOSE on the server, so this can only run after hydration).
  useEffect(() => {
    void Promise.resolve().then(() => {
      try {
        const dropped = window.sessionStorage.getItem(COMPOSE_DROP_KEY);
        if (!dropped) return;
        window.sessionStorage.removeItem(COMPOSE_DROP_KEY);
        setCompose(dropped);
        setChoice("editor");
        toast.success("Compose file imported — name the project to finish.");
      } catch {
        // Storage unavailable — nothing to import.
      }
    });
  }, []);

  function validateStep(target: Step): boolean {
    if (target >= 2 && !name.trim()) {
      setStep(1);
      setNameError({ message: "Give the project a name." });
      requestAnimationFrame(() => nameRef.current?.focus());
      return false;
    }
    if (target >= 3) {
      if (choice === "git") return false; // git has no review step — GitSourceForm submits at step 2.
      if (choice === "editor") {
        const check = parseCompose(compose);
        if (!check.ok) {
          setStep(2);
          setComposeIssue(check.error);
          return false;
        }
      }
      if (choice === "local") {
        const p = composePath.trim();
        if (!p || !looksAbsolute(p)) {
          setStep(2);
          setPathError({
            message: p ? "Use an absolute path." : "Enter the path to the compose file.",
            hint: "For example /opt/stacks/media/compose.yaml on the machine running Home.",
          });
          return false;
        }
      }
    }
    return true;
  }

  function goTo(target: Step) {
    if (target > step && !validateStep(target)) return;
    setFormError(null);
    setStep(target);
  }

  async function create() {
    if (submitting || !validateStep(3)) return;
    setSubmitting(true);
    setFormError(null);
    const meta = {
      name: name.trim(),
      icon,
      ...(description.trim() ? { description: description.trim() } : {}),
    };

    if (choice === "editor") {
      const out = await apiFetch<{ project: CreatedProject; deployment: DeploymentView | null }>("/api/projects", {
        json: { type: "inline", ...meta, compose, deploy },
      });
      if (out.ok) {
        finish(
          out.data.deployment ? deploymentHref(out.data.project.slug, out.data.deployment.id) : projectHref(out.data.project.slug, "containers"),
          out.data.deployment ? `Created ${out.data.project.name}. Deploying now.` : `Created ${out.data.project.name}`,
        );
        return;
      }
      fail(out);
      return;
    }

    if (choice === "local") {
      const out = await apiFetch<{ project: CreatedProject }>("/api/projects", {
        json: { type: "compose", name: meta.name, icon, composePath: composePath.trim() },
      });
      if (out.ok) {
        if (meta.description) {
          // The legacy compose import has no description field; set it right after (best effort).
          await apiFetch(`/api/projects/${encodeURIComponent(out.data.project.id)}`, {
            method: "PATCH",
            json: { description: meta.description },
          });
        }
        finish(projectHref(out.data.project.slug), `Created ${out.data.project.name}`);
        return;
      }
      if (out.status === 400 || out.status === 409) {
        setSubmitting(false);
        setStep(2);
        setPathError({
          message: out.error,
          hint:
            out.hint ??
            (out.status === 409
              ? "That compose project already belongs to a stack. Open its project instead, or pick another file."
              : "Check the path and that Home can read the file."),
        });
        return;
      }
      fail(out);
      return;
    }

    // empty / template: create an empty project first.
    const out = await apiFetch<{ project: CreatedProject }>("/api/projects", { json: { type: "empty", ...meta } });
    if (out.ok) {
      const slug = out.data.project.slug;
      finish(
        choice === "template" ? `/templates?project=${encodeURIComponent(slug)}` : projectHref(slug),
        choice === "template" ? `Created ${out.data.project.name}. Pick a template to deploy.` : `Created ${out.data.project.name}`,
      );
      return;
    }
    fail(out);
  }

  function finish(href: string, message: string) {
    setDone(true);
    toast.success(message);
    router.push(href);
  }

  /**
   * GitSourceForm's submit for the wizard: create the (empty) project once, then the git stack
   * on it. Details-field errors jump back to step 1 (`handled` so the form doesn't also report).
   */
  async function createFromGit(values: GitSourceValues): Promise<GitSubmitResult> {
    const meta = {
      name: name.trim(),
      icon,
      ...(description.trim() ? { description: description.trim() } : {}),
    };
    if (!gitProject.current) {
      const out = await apiFetch<{ project: CreatedProject }>("/api/projects", { json: { type: "empty", ...meta } });
      if (!out.ok) {
        if (out.field === "name") {
          setStep(1);
          setNameError({ message: out.error, hint: out.hint });
          requestAnimationFrame(() => nameRef.current?.focus());
          return { ...out, handled: true };
        }
        if (out.field === "description" || out.field === "icon") {
          setStep(1);
          setDetailsError({ message: out.error, hint: out.hint });
          return { ...out, handled: true };
        }
        return out;
      }
      gitProject.current = out.data.project;
    } else {
      // The project already exists (an earlier stack-create failed) — keep its details in sync, best effort.
      void apiFetch(`/api/projects/${encodeURIComponent(gitProject.current.id)}`, { method: "PATCH", json: meta });
    }
    return apiFetch<{ stack: StackView; deployment: DeploymentView | null }>(
      `/api/projects/${encodeURIComponent(gitProject.current.id)}/stacks`,
      { json: { source: "git", ...values } },
    );
  }

  function gitDone(stack: StackView, deployment: DeploymentView | null) {
    const project = gitProject.current;
    if (!project) return;
    finish(
      deployment
        ? deploymentHref(project.slug, deployment.id)
        : `${projectHref(project.slug, "containers")}#stack-${stack.slug}`,
      deployment ? `Created ${project.name}. Deploying ${stack.name}.` : `Created ${project.name}`,
    );
  }

  function fail(out: { status: number; error: string; hint?: string; field?: string; code?: string; data?: unknown }) {
    setSubmitting(false);
    if (out.status === 401) return;
    if (out.field === "name") {
      setStep(1);
      setNameError({ message: out.error, hint: out.hint });
      requestAnimationFrame(() => nameRef.current?.focus());
      return;
    }
    if (out.field === "description" || out.field === "icon") {
      setStep(1);
      setDetailsError({ message: out.error, hint: out.hint });
      return;
    }
    if (out.field === "compose" || out.code === "invalid_compose") {
      setStep(2);
      setComposeIssue(composeIssueFromServer(out, compose));
      return;
    }
    setFormError({ message: out.error, hint: out.hint ?? "Nothing was created. Try again in a moment." });
    requestAnimationFrame(() => document.getElementById("new-project-error")?.focus());
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (step < 3) goTo((step + 1) as Step);
    else void create();
  }

  const submitLabel =
    choice === "editor"
      ? deploy
        ? "Create and deploy"
        : "Create project"
      : choice === "template"
        ? "Create and pick a template"
        : "Create project";

  function pickChoice(c: StackSourceChoice) {
    setChoice(c);
    setFormError(null);
    if (c !== "git") setGitDirty(false);
  }

  const gitFlow = step === 2 && choice === "git";

  const steps: { n: Step; title: string; summary: string | null }[] = [
    { n: 1, title: "Details", summary: name.trim() || null },
    { n: 2, title: "First stack", summary: step > 2 ? STACK_SOURCE_CHOICES[choice].title : null },
  ];
  if (choice !== "git") {
    steps.push({ n: 3, title: choice === "editor" && deploy ? "Review and deploy" : "Review", summary: null });
  }

  return (
    <div data-testid="new-project-page">
      <PageHeader
        title="New project"
        description="Name it, choose where its first stack comes from, then deploy."
        actions={
          <Button asChild variant="outline" className={CONTROL}>
            <Link href="/projects">Cancel</Link>
          </Button>
        }
      />
      <PageBody>
        <div className="mx-auto grid max-w-5xl grid-cols-1 gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
          <nav aria-label="Steps" className="min-w-0">
            <ol className="flex gap-2 overflow-x-auto lg:flex-col lg:gap-1">
              {steps.map((s) => {
                const current = s.n === step;
                const complete = s.n < step;
                return (
                  <li key={s.n} className="min-w-0 shrink-0 lg:shrink">
                    <button
                      type="button"
                      onClick={() => goTo(s.n)}
                      disabled={submitting}
                      aria-current={current ? "step" : undefined}
                      data-testid={`new-project-step-${s.n}`}
                      className={cn(
                        "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm outline-none transition-colors duration-150 ease-standard focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11 motion-reduce:transition-none",
                        current ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                      )}
                    >
                      <span
                        className={cn(
                          "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums",
                          current
                            ? "border-foreground bg-foreground text-background"
                            : complete
                              ? "border-foreground/50 text-foreground"
                              : "border-border",
                        )}
                        aria-hidden
                      >
                        {complete ? <Check size={12} /> : s.n}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate">{s.title}</span>
                        {s.summary ? (
                          <span className="block truncate text-xs text-muted-foreground max-lg:hidden">{s.summary}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>

          {gitFlow ? (
            <div className="min-w-0 rounded-xl border border-border bg-card" data-testid="new-project-git">
              <div className="space-y-5 p-4 sm:p-6">
                <StepStack
                  headingRef={headingRef}
                  choice={choice}
                  onChoice={pickChoice}
                  compose={compose}
                  onCompose={(v) => {
                    setCompose(v);
                    setComposeIssue(null);
                  }}
                  validation={composeIssue ? { ok: false, error: composeIssue } : live}
                  composePath={composePath}
                  onComposePath={(v) => {
                    setComposePath(v);
                    setPathError(null);
                  }}
                  pathError={pathError}
                />
                <GitSourceForm
                  framed
                  heading={
                    <p className="text-sm text-muted-foreground">
                      Pick a repository and a compose file inside it. Home clones the repository and can redeploy on
                      every push.
                    </p>
                  }
                  onBack={() => goTo(1)}
                  onDone={gitDone}
                  onDirtyChange={setGitDirty}
                  onSubmit={createFromGit}
                  submitLabel={(d) => (d ? "Create and deploy" : "Create project")}
                />
              </div>
            </div>
          ) : (
          <form onSubmit={onSubmit} noValidate className="min-w-0 rounded-xl border border-border bg-card">
            <div className="space-y-5 p-4 sm:p-6">
              {step === 1 ? (
                <StepDetails
                  headingRef={headingRef}
                  nameRef={nameRef}
                  name={name}
                  onName={(v) => {
                    setName(v);
                    setNameError(null);
                  }}
                  nameError={nameError}
                  description={description}
                  onDescription={(v) => {
                    setDescription(v);
                    setDetailsError(null);
                  }}
                  icon={icon}
                  onIcon={setIcon}
                  detailsError={detailsError}
                />
              ) : step === 2 ? (
                <StepStack
                  headingRef={headingRef}
                  choice={choice}
                  onChoice={pickChoice}
                  compose={compose}
                  onCompose={(v) => {
                    setCompose(v);
                    setComposeIssue(null);
                  }}
                  validation={composeIssue ? { ok: false, error: composeIssue } : live}
                  composePath={composePath}
                  onComposePath={(v) => {
                    setComposePath(v);
                    setPathError(null);
                  }}
                  pathError={pathError}
                />
              ) : (
                <StepReview
                  headingRef={headingRef}
                  name={name.trim()}
                  description={description.trim()}
                  icon={icon}
                  choice={choice}
                  services={choice === "editor" ? live.services : []}
                  composePath={composePath.trim()}
                  deploy={deploy}
                  onDeploy={setDeploy}
                />
              )}

              {formError ? (
                <ErrorCallout
                  id="new-project-error"
                  data-testid="new-project-error"
                  title="Couldn't create the project"
                  message={formError.message}
                  hint={formError.hint}
                />
              ) : null}
            </div>

            <footer className="flex flex-col-reverse gap-2 rounded-b-xl border-t border-border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
              {step > 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  className={cn(CONTROL, "gap-1.5")}
                  onClick={() => goTo((step - 1) as Step)}
                  disabled={submitting}
                  data-testid="new-project-back"
                >
                  <ArrowLeft size={14} aria-hidden />
                  Back
                </Button>
              ) : (
                <span className="hidden sm:block" />
              )}
              {step < 3 ? (
                <Button
                  type="submit"
                  className={CONTROL}
                  disabled={step === 2 && choice === "editor" && !live.ok}
                  data-testid="new-project-next"
                >
                  Continue
                </Button>
              ) : (
                <Button type="submit" className={CONTROL} disabled={submitting} data-testid="new-project-submit">
                  {submitting ? <Spinner /> : null}
                  {submitting ? "Creating…" : submitLabel}
                </Button>
              )}
            </footer>
          </form>
          )}
        </div>
      </PageBody>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

function StepHeading({
  headingRef,
  title,
  description,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  title: string;
  description: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <h2 ref={headingRef} tabIndex={-1} className="text-base font-medium outline-none">
        {title}
      </h2>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

function StepDetails({
  headingRef,
  nameRef,
  name,
  onName,
  nameError,
  description,
  onDescription,
  icon,
  onIcon,
  detailsError,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  nameRef: RefObject<HTMLInputElement | null>;
  name: string;
  onName: (v: string) => void;
  nameError: FieldError | null;
  description: string;
  onDescription: (v: string) => void;
  icon: string | null;
  onIcon: (v: string | null) => void;
  detailsError: FieldError | null;
}) {
  return (
    <>
      <StepHeading
        headingRef={headingRef}
        title="Details"
        description="What is this project? A single app, or a cluster of related stacks."
      />
      <div className="space-y-2">
        <Label htmlFor="new-project-name">Name</Label>
        <Input
          ref={nameRef}
          id="new-project-name"
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder="Media"
          maxLength={60}
          autoFocus
          autoComplete="off"
          className={CONTROL}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? "new-project-name-error" : "new-project-name-help"}
          data-testid="new-project-name"
        />
        {nameError ? (
          <div id="new-project-name-error" className="space-y-0.5">
            <p className={ERROR}>{nameError.message}</p>
            {nameError.hint ? <p className={HELP}>{nameError.hint}</p> : null}
          </div>
        ) : (
          <p id="new-project-name-help" className={HELP}>
            Shown on Home and in the sidebar. You can rename it later.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="new-project-description">
          Description <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          id="new-project-description"
          value={description}
          onChange={(e) => onDescription(e.target.value)}
          maxLength={500}
          rows={2}
          placeholder="Movies, shows and music for the household"
          className="min-h-16 resize-none"
          data-testid="new-project-description"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="new-project-icon-search">Icon</Label>
        <IconPicker value={icon} onChange={onIcon} idPrefix="new-project" />
        <p className={HELP}>Automatic picks a logo from the project&apos;s container images.</p>
      </div>

      {detailsError ? <ErrorCallout message={detailsError.message} hint={detailsError.hint} /> : null}
    </>
  );
}

function StepStack({
  headingRef,
  choice,
  onChoice,
  compose,
  onCompose,
  validation,
  composePath,
  onComposePath,
  pathError,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  choice: StackSourceChoice;
  onChoice: (c: StackSourceChoice) => void;
  compose: string;
  onCompose: (v: string) => void;
  validation: { ok: boolean; error?: ComposeIssue | null };
  composePath: string;
  onComposePath: (v: string) => void;
  pathError: FieldError | null;
}) {
  return (
    <>
      <StepHeading
        headingRef={headingRef}
        title="First stack"
        description="A stack is one compose project. Projects can hold several; start with one."
      />
      <div
        role="radiogroup"
        aria-label="Where the first stack comes from"
        className="grid gap-3 sm:grid-cols-2"
        onKeyDown={radioGroupKeyDown}
      >
        {CHOICES.map((c) => (
          <ChoiceCard
            key={c}
            choice={c}
            selected={choice === c}
            onSelect={() => onChoice(c)}
            data-testid={`new-project-choice-${c}`}
            className={c === "empty" ? "sm:col-span-2" : undefined}
          />
        ))}
      </div>

      {choice === "editor" ? (
        <div className="space-y-2">
          <Label htmlFor="new-project-compose">Compose file</Label>
          <ComposeEditor
            id="new-project-compose"
            value={compose}
            onChange={onCompose}
            validation={validation}
            height="min(24rem, 55dvh)"
            data-testid="new-project-compose"
          />
          <p className={HELP}>
            Home keeps this file in its data folder. Secrets belong in the Environment tab after creating.
          </p>
        </div>
      ) : choice === "local" ? (
        <div className="space-y-2">
          <Label htmlFor="new-project-path">Compose file path</Label>
          <Input
            id="new-project-path"
            value={composePath}
            onChange={(e) => onComposePath(e.target.value)}
            placeholder="/opt/stacks/media/compose.yaml"
            autoComplete="off"
            spellCheck={false}
            className={cn(CONTROL, "font-mono text-[13px]")}
            aria-invalid={pathError ? true : undefined}
            aria-describedby={pathError ? "new-project-path-error new-project-path-help" : "new-project-path-help"}
            data-testid="new-project-path"
          />
          {pathError ? (
            <div id="new-project-path-error" className="space-y-0.5">
              <p className={ERROR}>{pathError.message}</p>
              {pathError.hint ? <p className={HELP}>{pathError.hint}</p> : null}
            </div>
          ) : null}
          <p id="new-project-path-help" className={HELP}>
            Absolute path to a compose.yaml, compose.yml, docker-compose.yaml or docker-compose.yml. Home never
            deletes it.
          </p>
        </div>
      ) : choice === "template" ? (
        <p className="rounded-lg border border-border px-3 py-2.5 text-sm text-muted-foreground">
          Home creates the project, then opens the template catalog so you can pick an app and review its settings
          before it deploys.
        </p>
      ) : choice === "empty" ? (
        <p className="rounded-lg border border-border px-3 py-2.5 text-sm text-muted-foreground">
          The project starts with no stacks. Add one or assign running containers from its Containers tab.
        </p>
      ) : null}
    </>
  );
}

function StepReview({
  headingRef,
  name,
  description,
  icon,
  choice,
  services,
  composePath,
  deploy,
  onDeploy,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  name: string;
  description: string;
  icon: string | null;
  choice: StackSourceChoice;
  services: { name: string; image: string | null; ports: { published?: number; target: number }[] }[];
  composePath: string;
  deploy: boolean;
  onDeploy: (v: boolean) => void;
}) {
  return (
    <>
      <StepHeading
        headingRef={headingRef}
        title={choice === "editor" && deploy ? "Review and deploy" : "Review"}
        description="Check everything, then create the project."
      />
      <dl className="divide-y divide-border rounded-lg border border-border">
        <ReviewRow label="Project">
          <span className="flex min-w-0 items-center gap-2.5">
            <AppIcon group={{ name: name || "?", icon, containers: [] }} size="sm" />
            <span className="min-w-0">
              <span className="block truncate font-medium text-foreground">{name}</span>
              {description ? <span className="block truncate text-xs text-muted-foreground">{description}</span> : null}
            </span>
          </span>
        </ReviewRow>
        <ReviewRow label="First stack">{STACK_SOURCE_CHOICES[choice].title}</ReviewRow>
        {choice === "editor" ? (
          <ReviewRow label="Services">
            {services.length === 0 ? (
              <span className="text-muted-foreground">None found</span>
            ) : (
              <ul className="space-y-1">
                {services.map((s) => (
                  <li key={s.name} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <span className="font-medium text-foreground">{s.name}</span>
                    <code className="truncate font-mono text-xs text-muted-foreground">{s.image ?? "built from source"}</code>
                    {s.ports.filter((p) => p.published).length > 0 ? (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        Port {s.ports.filter((p) => p.published).map((p) => `${p.published}:${p.target}`).join(", ")}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </ReviewRow>
        ) : null}
        {choice === "local" ? (
          <ReviewRow label="Compose file">
            <code className="block truncate font-mono text-xs" title={composePath}>
              {composePath}
            </code>
          </ReviewRow>
        ) : null}
      </dl>

      {choice === "editor" ? (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
          <div className="space-y-0.5">
            <Label htmlFor="new-project-deploy" className="cursor-pointer">
              Deploy now
            </Label>
            <p className={HELP}>Pull images and start the containers, then show the live log.</p>
          </div>
          <Switch id="new-project-deploy" checked={deploy} onCheckedChange={onDeploy} data-testid="new-project-deploy" />
        </div>
      ) : null}
    </>
  );
}

function ReviewRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
