"use client";

/**
 * "Deploy from Git" form — pick a connected provider (GitHub / Gitea / GitLab /
 * GitBucket), search its repositories, pick a branch and the compose file inside
 * it (repo-tree candidates + a live preview of the file). Creates the stack via
 * POST /api/projects/<id>/stacks { source: "git" } by default; the new-project
 * wizard passes an `onSubmit` that creates the project first.
 */

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Check } from "@/components/icons";
import { connectHref } from "@/components/integrations/providers";
import { Spinner, useReportDirty } from "@/components/projects/parts";
import { testIdFor } from "@/components/projects/testid";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { DialogFooter } from "@/components/ui/dialog";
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
import { Switch } from "@/components/ui/switch";
import { apiFetch, type ApiResult } from "@/lib/api-client";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { IntegrationView } from "@/lib/integrations/service";
import type { StackView } from "@/lib/stacks/service";
import { cn } from "@/lib/utils";
import { ErrorCallout } from "../shared";
import { useApiGet } from "../tabs/tab-shared";

const CONTROL = "h-9 max-md:h-11";
const FIELD = "space-y-2";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";

/** Lines of the compose file shown in the preview box. */
const PREVIEW_LINES = 8;
/** Candidate files offered as one-click picks. */
const MAX_CANDIDATES = 6;

/** Integration kinds that can back a git stack (mirrors GIT_PROVIDER_KINDS server-side). */
const GIT_KINDS = new Set(["github", "gitea", "gitlab", "gitbucket"]);

/** Poll-interval choices (minutes; "0" = off). Shared with the stack's Source card. */
export const GIT_POLL_OPTIONS = [
  { value: "0", label: "Off" },
  { value: "5", label: "Every 5 minutes" },
  { value: "15", label: "Every 15 minutes" },
  { value: "60", label: "Every hour" },
] as const;

export interface GitSourceValues {
  name?: string;
  integrationId: string;
  /** "owner/repo". */
  repo: string;
  branch: string;
  /** Repo-root-relative path of the compose file. */
  composeFile: string;
  autoDeploy: boolean;
  /** Minutes between remote-head polls; null = off. */
  pollIntervalMin: number | null;
  deploy: boolean;
}

/** apiFetch-shaped result; `handled` tells the form the caller already surfaced the failure. */
export type GitSubmitResult = ApiResult<{ stack: StackView; deployment: DeploymentView | null }> & {
  handled?: boolean;
};

interface GitRepo {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description?: string | null;
}
interface ReposResponse {
  repos: GitRepo[];
  nextPage: string | null;
}
interface BranchesResponse {
  branches: { name: string; commitSha: string; protected: boolean }[];
}
interface TreeResponse {
  candidates: string[];
  files: string[];
}
interface FilePreviewResponse {
  path: string;
  ref: string;
  size: number;
  preview: string;
  truncated: boolean;
  totalLines: number;
}

interface FieldError {
  message: string;
  hint?: string;
}
type FieldKey = "integration" | "repo" | "branch" | "file" | "name";
type FormErrors = Partial<Record<FieldKey, FieldError>> & { form?: FieldError | null };

const FIELD_IDS: Record<FieldKey, string> = {
  integration: "git-integration",
  repo: "git-repo",
  branch: "git-branch",
  file: "git-compose-file",
  name: "git-name",
};

/** Same rule as the server schema: repo-root-relative posix path, no ".."/empty segments. */
function validRepoPath(p: string): boolean {
  return p !== "" && !p.startsWith("/") && !p.split("/").some((s) => s === "" || s === "..");
}

export function GitSourceForm({
  projectId,
  onSubmit,
  onBack,
  onDone,
  onDirtyChange,
  submitLabel,
  heading,
  framed = false,
}: {
  /** Project the stack is added to (used by the default submit; not needed with `onSubmit`). */
  projectId?: string;
  /** Custom create call — the wizard uses it to create the project first. */
  onSubmit?: (values: GitSourceValues) => Promise<GitSubmitResult>;
  onBack?: () => void;
  onDone: (stack: StackView, deployment: DeploymentView | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Fixed label, or a function of the "Deploy now" switch. */
  submitLabel?: string | ((deploy: boolean) => string);
  /** Overrides the built-in heading; `null` hides it (the dialog supplies DialogTitle). */
  heading?: ReactNode;
  /** Rendered inside a padded card: the footer hugs the card edges like the wizard's. */
  framed?: boolean;
}) {
  const [integrationId, setIntegrationId] = useState("");
  const [repo, setRepo] = useState<string | null>(null);
  const [pickedBranch, setPickedBranch] = useState("");
  const [composeFile, setComposeFile] = useState("");
  const [autoDeploy, setAutoDeploy] = useState(true);
  const [poll, setPoll] = useState(0);
  const [deploy, setDeploy] = useState(true);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  /** fullName → repo row, kept so the default branch survives combobox paging. */
  const [repoMeta, setRepoMeta] = useState<Record<string, GitRepo>>({});

  const base = integrationId ? `/api/git/${encodeURIComponent(integrationId)}` : "";
  const integrationsQ = useApiGet<{ integrations: IntegrationView[] }>("/api/integrations");
  const providers = (integrationsQ.data?.integrations ?? []).filter((i) => GIT_KINDS.has(i.kind));
  const branchesQ = useApiGet<BranchesResponse>(repo ? `${base}/branches?repo=${encodeURIComponent(repo)}` : null);
  const branches = branchesQ.data?.branches ?? [];
  // The branch the user picked, else the repository's default branch once branches load
  // (derived during render so it follows repo changes without an effect).
  const defaultPick = (() => {
    const list = branchesQ.data?.branches;
    if (!repo || !list || list.length === 0) return undefined;
    const wanted = repoMeta[repo]?.defaultBranch;
    return (wanted && list.some((b) => b.name === wanted) ? wanted : undefined) ?? list[0].name;
  })();
  const branch = pickedBranch !== "" ? pickedBranch : (defaultPick ?? "");

  const treeQ = useApiGet<TreeResponse>(
    repo && branch ? `${base}/tree?repo=${encodeURIComponent(repo)}&ref=${encodeURIComponent(branch)}` : null,
  );
  const candidates = treeQ.data?.candidates ?? [];

  // Debounce the file path so the preview fetch waits for a pause in typing.
  const [previewPath, setPreviewPath] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setPreviewPath(composeFile.trim()), 300);
    return () => window.clearTimeout(t);
  }, [composeFile]);
  const previewUrl =
    repo && branch && validRepoPath(previewPath)
      ? `${base}/file?repo=${encodeURIComponent(repo)}&ref=${encodeURIComponent(branch)}&path=${encodeURIComponent(previewPath)}`
      : null;
  const fileQ = useApiGet<FilePreviewResponse>(previewUrl);

  const dirty = integrationId !== "" || repo !== null || composeFile.trim() !== "" || name.trim() !== "";
  useReportDirty(dirty, onDirtyChange);

  const loadRepos = useCallback(
    async (q: string, signal: AbortSignal): Promise<ComboboxOption[]> => {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      const qs = params.toString();
      const out = await apiFetch<ReposResponse>(`${base}/repos${qs ? `?${qs}` : ""}`, { signal });
      if (!out.ok) throw new Error(out.error);
      return out.data.repos.map((r) => {
        setRepoMeta((m) => ({ ...m, [r.fullName]: r }));
        return {
          value: r.fullName,
          label: r.fullName,
          description: r.description ?? (r.private ? "Private" : undefined),
          keywords: [r.name, r.owner],
        };
      });
    },
    [base],
  );

  function clearError(key: FieldKey) {
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }

  function pickIntegration(id: string) {
    setIntegrationId(id);
    setRepo(null);
    setPickedBranch("");
    setComposeFile("");
    setErrors({});
  }

  function pickRepo(value: string | null) {
    setRepo(value);
    setPickedBranch("");
    setComposeFile("");
    setErrors((e) => ({ ...e, repo: undefined, branch: undefined, file: undefined }));
  }

  async function defaultSubmit(values: GitSourceValues): Promise<GitSubmitResult> {
    return apiFetch(`/api/projects/${encodeURIComponent(projectId ?? "")}/stacks`, {
      json: { source: "git", ...values },
    });
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (saving) return;
    const errs: FormErrors = {};
    if (!integrationId) errs.integration = { message: "Pick a connected provider." };
    if (!repo) errs.repo = { message: "Pick a repository." };
    if (!branch) errs.branch = { message: "Pick a branch." };
    const file = composeFile.trim();
    if (!file) {
      errs.file = { message: "Pick or type the compose file." };
    } else if (!validRepoPath(file)) {
      errs.file = {
        message: "Use a path inside the repository, like compose.yaml.",
        hint: "Forward slashes, no leading slash, no .. segments.",
      };
    }
    setErrors(errs);
    const order: FieldKey[] = ["integration", "repo", "branch", "file", "name"];
    const first = order.find((k) => errs[k]);
    if (first) {
      requestAnimationFrame(() => document.getElementById(FIELD_IDS[first])?.focus());
      return;
    }
    setSaving(true);
    const values: GitSourceValues = {
      integrationId,
      repo: repo!,
      branch,
      composeFile: file,
      autoDeploy,
      pollIntervalMin: poll > 0 ? poll : null,
      deploy,
      ...(name.trim() ? { name: name.trim() } : {}),
    };
    const out = await (onSubmit ?? defaultSubmit)(values);
    setSaving(false);
    if (out.ok) {
      onDone(out.data.stack, out.data.deployment);
      return;
    }
    if (out.handled || out.status === 401) return;
    // Server field names → form fields (composeFile → file, integrationId → integration).
    const mapped = out.field === "composeFile" ? "file" : out.field === "integrationId" ? "integration" : out.field;
    if (mapped === "integration" || mapped === "repo" || mapped === "branch" || mapped === "file" || mapped === "name") {
      setErrors({ [mapped]: { message: out.error, hint: out.hint } });
      requestAnimationFrame(() => document.getElementById(FIELD_IDS[mapped])?.focus());
    } else {
      setErrors({ form: { message: out.error, hint: out.hint ?? "Check the repository settings and try again." } });
      requestAnimationFrame(() => document.getElementById("git-form-error")?.focus());
    }
  }

  const canSubmit = integrationId !== "" && repo !== null && branch !== "" && composeFile.trim() !== "";
  const label =
    typeof submitLabel === "function" ? submitLabel(deploy) : (submitLabel ?? (deploy ? "Create and deploy" : "Create stack"));

  const body = (
    <>
      {heading !== null
        ? (heading ?? (
            <div className="space-y-1">
              <h2 className="text-base font-medium">Deploy from Git</h2>
              <p className="text-sm text-muted-foreground">
                Pick a repository and a compose file inside it. Home clones the repository and can redeploy on every
                push.
              </p>
            </div>
          ))
        : null}

      {/* Provider */}
      <div className={FIELD}>
        <Label htmlFor="git-integration">Git provider</Label>
        {integrationsQ.loading && !integrationsQ.data ? (
          <Skeleton className={cn("w-full rounded-lg", CONTROL)} />
        ) : integrationsQ.error && !integrationsQ.data ? (
          <ErrorCallout
            message={integrationsQ.error.message}
            hint={integrationsQ.error.hint}
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-md:h-11"
                onClick={() => void integrationsQ.reload()}
              >
                Try again
              </Button>
            }
          />
        ) : providers.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-3 text-sm text-muted-foreground">
            No git provider is connected yet.{" "}
            <Link href={connectHref("github")} className="font-medium text-foreground underline underline-offset-4">
              Connect a provider
            </Link>{" "}
            — GitHub, Gitea, GitLab or GitBucket.
          </p>
        ) : (
          <Select value={integrationId || undefined} onValueChange={pickIntegration}>
            <SelectTrigger
              id="git-integration"
              className={cn("w-full", CONTROL)}
              aria-invalid={errors.integration ? true : undefined}
              aria-describedby={errors.integration ? "git-integration-error" : undefined}
              data-testid="git-integration"
            >
              <SelectValue placeholder="Pick a provider" />
            </SelectTrigger>
            <SelectContent position="popper">
              {providers.map((i) => (
                <SelectItem key={i.id} value={i.id} className="pointer-coarse:min-h-11">
                  {i.name}
                  {i.status === "error" ? <span className="text-muted-foreground"> — needs attention</span> : null}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {errors.integration ? (
          <p id="git-integration-error" className={ERROR}>
            {errors.integration.message}{" "}
            {errors.integration.hint ? <span className="text-muted-foreground">{errors.integration.hint}</span> : null}
          </p>
        ) : (
          <p className={HELP}>The connection Home clones and watches through.</p>
        )}
      </div>

      {/* Repository */}
      <div className={FIELD}>
        <Label id="git-repo-label">Repository</Label>
        <Combobox
          key={integrationId || "none"}
          id="git-repo"
          value={repo}
          onChange={(v) => pickRepo(v)}
          loadOptions={integrationId ? loadRepos : undefined}
          disabled={!integrationId}
          selectedOptions={repo ? [{ value: repo, label: repo }] : undefined}
          placeholder={integrationId ? "Pick a repository" : "Pick a provider first"}
          searchPlaceholder="Search repositories…"
          emptyText="No repositories found — try a different search."
          loadingText="Loading repositories…"
          aria-labelledby="git-repo-label"
          aria-invalid={errors.repo ? true : undefined}
          aria-describedby={errors.repo ? "git-repo-error" : undefined}
          data-testid="git-repo"
        />
        {errors.repo ? (
          <p id="git-repo-error" className={ERROR}>
            {errors.repo.message}{" "}
            {errors.repo.hint ? <span className="text-muted-foreground">{errors.repo.hint}</span> : null}
          </p>
        ) : (
          <p className={HELP}>Search by name — Home deploys the owner/repo you pick.</p>
        )}
      </div>

      {/* Branch */}
      <div className={FIELD}>
        <Label htmlFor="git-branch">Branch</Label>
        <Select
          value={branch || undefined}
          onValueChange={(v) => {
            setPickedBranch(v);
            clearError("branch");
          }}
          disabled={!repo}
        >
          <SelectTrigger
            id="git-branch"
            className={cn("w-full", CONTROL)}
            aria-invalid={errors.branch ? true : undefined}
            data-testid="git-branch"
          >
            <SelectValue
              placeholder={repo ? (branchesQ.loading && !branchesQ.data ? "Loading branches…" : "Pick a branch") : "Pick a repository first"}
            />
          </SelectTrigger>
          <SelectContent position="popper">
            {branches.map((b) => (
              <SelectItem key={b.name} value={b.name} className="pointer-coarse:min-h-11">
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.branch ? (
          <p className={ERROR}>
            {errors.branch.message}{" "}
            {errors.branch.hint ? <span className="text-muted-foreground">{errors.branch.hint}</span> : null}
          </p>
        ) : branchesQ.error && repo ? (
          <p className={ERROR}>
            {branchesQ.error.message}{" "}
            <button type="button" className="underline underline-offset-2" onClick={() => void branchesQ.reload()}>
              Try again
            </button>
          </p>
        ) : (
          <p className={HELP}>Home deploys new commits on this branch.</p>
        )}
      </div>

      {/* Compose file */}
      <div className={FIELD}>
        <Label id="git-file-label" htmlFor="git-compose-file">
          Compose file
        </Label>
        {repo && branch && treeQ.loading && !treeQ.data ? (
          <div className="grid gap-2" aria-hidden>
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-2/3 rounded-lg" />
          </div>
        ) : null}
        {repo && branch && candidates.length > 0 ? (
          <div
            role="radiogroup"
            aria-label="Compose files in this branch"
            className="grid gap-2"
            data-testid="git-compose-candidates"
          >
            {candidates.slice(0, MAX_CANDIDATES).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={composeFile === p}
                onClick={() => {
                  setComposeFile(p);
                  clearError("file");
                }}
                data-testid={`git-candidate-${testIdFor(p)}`}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left outline-none transition-colors duration-150 ease-standard focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none pointer-coarse:min-h-11",
                  composeFile === p ? "border-foreground/60 bg-accent/40" : "border-border hover:bg-accent/40",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-full border",
                    composeFile === p ? "border-foreground bg-foreground text-background" : "border-input",
                  )}
                >
                  {composeFile === p ? <Check size={10} /> : null}
                </span>
                <code className="min-w-0 truncate font-mono text-[13px]">{p}</code>
              </button>
            ))}
          </div>
        ) : null}
        <Input
          id="git-compose-file"
          value={composeFile}
          onChange={(e) => {
            setComposeFile(e.target.value);
            clearError("file");
          }}
          placeholder="compose.yaml"
          disabled={!repo}
          autoComplete="off"
          spellCheck={false}
          className={cn(CONTROL, "font-mono text-[13px]")}
          aria-invalid={errors.file ? true : undefined}
          aria-describedby={errors.file ? "git-compose-file-error" : "git-compose-file-help"}
          data-testid="git-compose-file"
        />
        {errors.file ? (
          <div id="git-compose-file-error" className="space-y-0.5">
            <p className={ERROR}>{errors.file.message}</p>
            {errors.file.hint ? <p className={HELP}>{errors.file.hint}</p> : null}
          </div>
        ) : (
          <p id="git-compose-file-help" className={HELP}>
            {repo && branch && treeQ.data && candidates.length === 0
              ? "No compose.yaml or docker-compose.yml found on this branch — type the path."
              : "Path inside the repository, like compose.yaml."}
          </p>
        )}
        {treeQ.error && repo && branch ? (
          <p className={HELP}>Couldn&apos;t list files on this branch ({treeQ.error.message}) — type the path yourself.</p>
        ) : null}

        {/* Live preview (debounced path → GET /api/git/<id>/file) */}
        {previewUrl ? (
          <div className="pt-1">
            {fileQ.loading && !fileQ.data ? (
              <div className="rounded-lg border border-border p-3" aria-hidden>
                <Skeleton className="h-3 w-11/12" />
                <Skeleton className="mt-2 h-3 w-2/3" />
                <Skeleton className="mt-2 h-3 w-1/3" />
              </div>
            ) : fileQ.error && !fileQ.data ? (
              <p className={ERROR}>
                {fileQ.error.message}
                {fileQ.error.hint ? <span className="text-muted-foreground"> {fileQ.error.hint}</span> : null}
              </p>
            ) : fileQ.data ? (
              <div className="overflow-hidden rounded-lg border border-border" data-testid="git-file-preview">
                <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
                  <span className="truncate font-mono">{fileQ.data.path}</span>
                  <span className="shrink-0 tabular-nums">
                    {fileQ.data.totalLines} {fileQ.data.totalLines === 1 ? "line" : "lines"}
                  </span>
                </div>
                <pre className="max-h-44 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed text-muted-foreground">
                  {fileQ.data.preview.split("\n").slice(0, PREVIEW_LINES).join("\n") || "(empty file)"}
                </pre>
                {fileQ.data.totalLines > PREVIEW_LINES ? (
                  <p className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
                    Showing the first {PREVIEW_LINES} of {fileQ.data.totalLines} lines
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Options */}
      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="space-y-0.5">
          <Label htmlFor="git-autodeploy" className="cursor-pointer">
            Redeploy on push
          </Label>
          <p className={HELP}>A push to the branch enqueues a deployment. Home generates the webhook secret.</p>
        </div>
        <Switch id="git-autodeploy" checked={autoDeploy} onCheckedChange={setAutoDeploy} data-testid="git-autodeploy" />
      </div>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="space-y-0.5">
          <Label htmlFor="git-poll" className="cursor-pointer">
            Check for new commits
          </Label>
          <p className={HELP}>When pushes can&apos;t reach Home (no public URL), poll the repository instead.</p>
        </div>
        <Select value={String(poll)} onValueChange={(v) => setPoll(Number(v))}>
          <SelectTrigger id="git-poll" className="w-40 shrink-0" data-testid="git-poll">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {GIT_POLL_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value} className="pointer-coarse:min-h-11">
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="space-y-0.5">
          <Label htmlFor="git-deploy" className="cursor-pointer">
            Deploy now
          </Label>
          <p className={HELP}>Clone, pull images and start the containers right after adding.</p>
        </div>
        <Switch id="git-deploy" checked={deploy} onCheckedChange={setDeploy} data-testid="git-deploy" />
      </div>

      {/* Name (optional) */}
      <div className={FIELD}>
        <Label htmlFor="git-name">
          Stack name <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id="git-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            clearError("name");
          }}
          placeholder={repo ? `Defaults to "${repo.split("/")[1]}"` : "Defaults to the repository name"}
          maxLength={60}
          autoComplete="off"
          className={CONTROL}
          aria-invalid={errors.name ? true : undefined}
        />
        {errors.name ? (
          <p className={ERROR}>
            {errors.name.message} {errors.name.hint ? <span className="text-muted-foreground">{errors.name.hint}</span> : null}
          </p>
        ) : null}
      </div>

      {errors.form ? <ErrorCallout id="git-form-error" message={errors.form.message} hint={errors.form.hint} /> : null}
    </>
  );

  const footerButtons = (
    <>
      {onBack ? (
        <Button type="button" variant="ghost" className={cn(CONTROL, "gap-1.5")} onClick={onBack} disabled={saving}>
          <ArrowLeft size={14} aria-hidden />
          Back
        </Button>
      ) : (
        <span className="hidden sm:block" />
      )}
      <Button type="submit" className={CONTROL} disabled={saving || !canSubmit} data-testid="git-submit">
        {saving ? <Spinner /> : null}
        {label}
      </Button>
    </>
  );

  return (
    <form
      onSubmit={(e) => void submit(e)}
      noValidate
      className={cn("grid min-w-0", !framed && "gap-5")}
      data-testid="git-source-form"
    >
      {framed ? <div className="grid min-w-0 gap-5">{body}</div> : body}
      {framed ? (
        <div className="-mx-4 -mb-4 mt-5 flex flex-col-reverse gap-2 rounded-b-xl border-t border-border bg-muted/30 p-4 sm:-mx-6 sm:-mb-6 sm:flex-row sm:items-center sm:justify-between">
          {footerButtons}
        </div>
      ) : (
        <DialogFooter className="sm:justify-between">{footerButtons}</DialogFooter>
      )}
    </form>
  );
}
