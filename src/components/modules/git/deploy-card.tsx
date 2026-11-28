"use client";

/**
 * "Deploy a repository": the shared GitSourceForm (provider → repo → branch →
 * compose file → options) plus an "Add to" picker — an existing project or a
 * new one. New projects go through POST /api/projects { type: "empty" } first
 * (same two-call flow as the new-project wizard); the stack itself posts to
 * POST /api/projects/<id>/stacks { source: "git" }, which validates the
 * repo/branch/file and enqueues the deployment.
 */

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  GitSourceForm,
  type GitSourceValues,
  type GitSubmitResult,
} from "@/components/project/git/git-source-form";
import { deploymentHref, projectHref } from "@/components/project/shared";
import { useApiGet } from "@/components/project/tabs/tab-shared";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-client";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { ProjectsOverview } from "@/lib/projects/service";
import type { StackView } from "@/lib/stacks/service";
import { cn } from "@/lib/utils";

const CONTROL = "h-9 max-md:h-11";
const FIELD = "space-y-2";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";

/** Select value for "create a project for this repo". */
const NEW_PROJECT = "new";

interface ProjectOption {
  id: string;
  name: string;
  slug: string;
}

interface FieldError {
  message: string;
  hint?: string;
}

export function GitDeployCard({ onDeployed }: { onDeployed: () => void }) {
  const router = useRouter();
  /** Remounts the form after a successful deploy so it's clean for the next repo. */
  const [formKey, setFormKey] = useState(0);
  const [target, setTarget] = useState<string>(NEW_PROJECT);
  const [newName, setNewName] = useState("");
  const [targetError, setTargetError] = useState<FieldError | null>(null);
  /** Project the git flow created — kept as a select option until /api/projects reloads. */
  const [createdProject, setCreatedProject] = useState<ProjectOption | null>(null);
  /** Project created this session; lets a failed stack-create retry without duplicating it. */
  const gitProject = useRef<ProjectOption | null>(null);

  const projectsQ = useApiGet<ProjectsOverview>("/api/projects");
  const projectOptions = useMemo<ProjectOption[]>(() => {
    const list = (projectsQ.data?.groups ?? [])
      .filter((g) => g.projectId && g.slug)
      .map((g) => ({ id: g.projectId as string, name: g.name, slug: g.slug as string }));
    if (createdProject && !list.some((p) => p.id === createdProject.id)) list.push(createdProject);
    return list;
  }, [projectsQ.data, createdProject]);

  /**
   * Resolve the target (create the project first when "A new project" is
   * picked), then POST the git stack. Project-name field errors land on the
   * picker (`handled` so the form doesn't double-report them).
   */
  async function submit(values: GitSourceValues): Promise<GitSubmitResult> {
    let projectId: string;
    if (target === NEW_PROJECT) {
      if (!gitProject.current) {
        const out = await apiFetch<{ project: ProjectOption }>("/api/projects", {
          json: { type: "empty", name: newName.trim() || values.repo.split("/")[1] || values.repo },
        });
        if (!out.ok) {
          if (out.field === "name") {
            setTargetError({ message: out.error, hint: out.hint });
            requestAnimationFrame(() => document.getElementById("git-new-project-name")?.focus());
            return { ...out, handled: true };
          }
          return out;
        }
        gitProject.current = out.data.project;
        setCreatedProject(out.data.project);
      }
      projectId = gitProject.current.id;
    } else {
      projectId = target;
    }
    return apiFetch<{ stack: StackView; deployment: DeploymentView | null }>(
      `/api/projects/${encodeURIComponent(projectId)}/stacks`,
      { json: { source: "git", ...values } },
    );
  }

  function onDone(stack: StackView, deployment: DeploymentView | null) {
    const project = target === NEW_PROJECT ? gitProject.current : projectOptions.find((p) => p.id === target);
    const slug = project?.slug;
    toast.success(
      deployment ? `Deploying ${stack.name}` : `Added ${stack.name}${project ? ` to ${project.name}` : ""}`,
      {
        ...(slug && deployment
          ? {
              action: {
                label: "View deployment",
                onClick: () => router.push(deploymentHref(slug, deployment.id)),
              },
            }
          : slug
            ? {
                action: {
                  label: "Open project",
                  onClick: () => router.push(`${projectHref(slug, "containers")}#stack-${stack.slug}`),
                },
              }
            : {}),
      },
    );
    // Next "new" really means new — a used project becomes a normal target.
    if (target === NEW_PROJECT && gitProject.current) {
      setTarget(gitProject.current.id);
      gitProject.current = null;
    }
    setNewName("");
    setFormKey((k) => k + 1);
    void projectsQ.reload();
    onDeployed();
  }

  const picker = (
    <div className={FIELD}>
      <Label htmlFor="git-target-project">Project</Label>
      {projectsQ.loading && !projectsQ.data ? (
        <Skeleton className={cn("w-full rounded-lg", CONTROL)} />
      ) : (
        <>
          <Select
            value={target}
            onValueChange={(v) => {
              setTarget(v);
              setTargetError(null);
            }}
          >
            <SelectTrigger
              id="git-target-project"
              className={cn("w-full", CONTROL)}
              aria-invalid={targetError ? true : undefined}
              data-testid="git-target-project"
            >
              <SelectValue placeholder="Pick a project" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={NEW_PROJECT} className="pointer-coarse:min-h-11">
                A new project
              </SelectItem>
              {projectOptions.map((p) => (
                <SelectItem key={p.id} value={p.id} className="pointer-coarse:min-h-11">
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {target === NEW_PROJECT ? (
            <Input
              id="git-new-project-name"
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                setTargetError(null);
              }}
              placeholder="Defaults to the repository name"
              maxLength={60}
              autoComplete="off"
              className={CONTROL}
              aria-invalid={targetError ? true : undefined}
              data-testid="git-new-project-name"
            />
          ) : null}
          {targetError ? (
            <p className={ERROR} id="git-target-error">
              {targetError.message}{" "}
              {targetError.hint ? <span className="text-muted-foreground">{targetError.hint}</span> : null}
            </p>
          ) : projectsQ.error && !projectsQ.data ? (
            <p className={HELP}>
              Couldn&apos;t load your projects — deploying creates a new one.{" "}
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => void projectsQ.reload()}
              >
                Try again
              </button>
            </p>
          ) : (
            <p className={HELP}>Stacks can share a project or get their own — pick where this one goes.</p>
          )}
        </>
      )}
    </div>
  );

  return (
    <section
      aria-labelledby="git-deploy-heading"
      data-testid="git-deploy-card"
      className="min-w-0 rounded-xl border border-border bg-card"
    >
      <div className="space-y-5 p-4 sm:p-6">
        <div className="space-y-1">
          <h2 id="git-deploy-heading" className="text-base font-medium">
            Deploy a repository
          </h2>
          <p className="text-sm text-muted-foreground">
            Pick a repository and a compose file inside it. Home clones the repository and can redeploy on every
            push.
          </p>
        </div>
        <GitSourceForm
          key={formKey}
          framed
          heading={picker}
          onSubmit={submit}
          onDone={onDone}
          submitLabel={(d) => (d ? "Deploy repository" : "Add stack")}
        />
      </div>
    </section>
  );
}
