import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { toHostPath } from "@/lib/backups/config";
import { getComposeRunner } from "@/lib/compose";
import { parseCompose, normalizeComposeProjectName, type ComposeModel } from "@/lib/compose/parse";
import { ComposeRunError, type ComposeRunner, type ComposeError } from "@/lib/compose/runner";
import { writeAudit } from "@/lib/db/audit";
import { dataDir, getDb, type Db } from "@/lib/db/client";
import {
  deployments,
  projects,
  stacks,
  type Deployment,
  type Project,
  type Stack,
  type StackSource,
} from "@/lib/db/schema";
import { getDocker, type DockerClient } from "@/lib/docker";
import type { ContainerSummary, ProjectGroup, StackSummary } from "@/lib/docker/types";
import { workloadKey } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { isDeploymentActive, toDeploymentView, type DeploymentView } from "@/lib/deploy/engine";
import { parseEnv, updateEnvText, validateEnvKey, type EnvEntry } from "@/lib/projects/env-file";
import { inspectComposeFile, loadGroups, slugify, uniqueSlug } from "@/lib/projects/service";
import { checkoutStackRepo, envPathFor } from "@/lib/git/checkout";
import { getGitProvider, type GitProvider } from "@/lib/git/providers";
import { getIntegrationSecret } from "@/lib/integrations/service";
import { encryptSecret } from "@/lib/secrets";

/**
 * Stacks = compose projects inside a Home project. Managed stacks
 * (inline/template/git) keep their files under
 * HOME_DATA_DIR/projects/<project-slug>/<stack-slug>/; `local` stacks point
 * at the user's own compose file, which Home never deletes.
 */

export const MAX_COMPOSE_BYTES = 1_000_000;
export const MAX_ENV_BYTES = 256_000;
const COMPOSE_FILE = "compose.yaml";

export interface StackDeps {
  db?: Db;
  dataDir?: string;
  /** Used to avoid adopting containers of an unregistered compose label. */
  docker?: DockerClient | null;
  runner?: ComposeRunner;
  userId?: string | null;
  /** Git provider overrides (tests / demo). */
  git?: GitDeps;
}

export interface GitDeps {
  /** Skip provider resolution entirely. */
  provider?: GitProvider;
  fetch?: typeof fetch;
  demo?: boolean;
}

export function managedRoot(root: string = dataDir()): string {
  return path.join(root, "projects");
}

export function managedStackDir(projectSlug: string, stackSlug: string, root?: string): string {
  return path.join(managedRoot(root), projectSlug, stackSlug);
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

export interface ComposeValidation {
  ok: boolean;
  error?: ComposeError;
  services?: ComposeModel["services"];
  volumes?: string[];
}

export function validateComposeText(content: string, envText = ""): ComposeValidation {
  if (Buffer.byteLength(content, "utf8") > MAX_COMPOSE_BYTES) {
    return { ok: false, error: { code: "invalid_compose", message: "The compose file is larger than 1 MB." } };
  }
  const env = Object.fromEntries(parseEnv(envText).map((e) => [e.key, e.value]));
  const res = parseCompose(content, { env });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, services: res.model.services, volumes: res.model.volumes };
}

function assertValidCompose(content: string, envText: string): ComposeModel["services"] {
  const v = validateComposeText(content, envText);
  if (!v.ok) {
    throw new ServiceError(400, v.error!.message, {
      code: v.error!.code,
      hint: v.error!.hint ?? "Fix the compose file and try again.",
      field: "compose",
    });
  }
  return v.services!;
}

export type EnvInput = string | EnvEntry[] | undefined;

export function envToText(env: EnvInput): string {
  if (env === undefined) return "";
  if (typeof env === "string") {
    if (Buffer.byteLength(env, "utf8") > MAX_ENV_BYTES) {
      throw new ServiceError(400, "The .env content is too large.", { field: "env" });
    }
    return env.endsWith("\n") || env === "" ? env : env + "\n";
  }
  const seen = new Set<string>();
  for (const e of env) {
    if (!validateEnvKey(e.key)) {
      throw new ServiceError(400, `Invalid environment variable name: ${e.key}`, { code: "invalid_env_key", field: "env" });
    }
    if (seen.has(e.key)) throw new ServiceError(400, `Duplicate environment variable: ${e.key}`, { field: "env" });
    seen.add(e.key);
  }
  return updateEnvText("", env);
}

async function writeAtomic(file: string, content: string, opts: { backup?: boolean; mode?: number } = {}): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  if (opts.backup) {
    const exists = await fs.stat(file).then((s) => s.isFile()).catch(() => false);
    if (exists) await fs.copyFile(file, `${file}.bak`);
  }
  const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
  await fs.writeFile(tmp, content, { encoding: "utf8", mode: opts.mode });
  try {
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export type StackView = Omit<Stack, "git"> & {
  git: (Omit<NonNullable<Stack["git"]>, "webhookSecretEnc"> & { hasWebhookSecret: boolean }) | null;
};

/** API shape: never includes encrypted secrets. */
export function toStackView(stack: Stack): StackView {
  if (!stack.git) return { ...stack, git: null };
  const { webhookSecretEnc, ...git } = stack.git;
  return { ...stack, git: { ...git, hasWebhookSecret: !!webhookSecretEnc } };
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

export async function getStackOr404(id: string, db: Db = getDb()): Promise<Stack> {
  const rows = await db.select().from(stacks).where(eq(stacks.id, id)).limit(1);
  if (rows.length === 0) throw new ServiceError(404, "Stack not found.", { code: "not_found" });
  return rows[0];
}

/** Find a project by id or slug. */
export async function resolveProject(idOrSlug: string, db: Db = getDb()): Promise<Project> {
  const byId = await db.select().from(projects).where(eq(projects.id, idOrSlug)).limit(1);
  if (byId[0]) return byId[0];
  const bySlug = await db.select().from(projects).where(eq(projects.slug, idOrSlug)).limit(1);
  if (bySlug[0]) return bySlug[0];
  throw new ServiceError(404, "Project not found.", { code: "not_found" });
}

export async function listStacks(projectId: string, db: Db = getDb()): Promise<Stack[]> {
  return db.select().from(stacks).where(eq(stacks.projectId, projectId)).orderBy(asc(stacks.createdAt));
}

export async function listStackDeployments(stackId: string, opts: { limit?: number } = {}, db: Db = getDb()): Promise<Deployment[]> {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 200);
  return db.select().from(deployments).where(eq(deployments.stackId, stackId)).orderBy(desc(deployments.startedAt)).limit(limit);
}

// ---------------------------------------------------------------------------
// Detail loaders (group + stacks + latest deployments)
// ---------------------------------------------------------------------------

export interface ProjectDetail {
  project: Project;
  group: ProjectGroup | null;
  stacks: (StackView & { summary: StackSummary | null })[];
  demoMode: boolean;
  docker: { reachable: boolean; message?: string };
}

export async function loadProjectDetail(idOrSlug: string, deps: StackDeps = {}): Promise<ProjectDetail> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(idOrSlug, db);
  const overview = await loadGroups(db, deps.docker ?? getDocker());
  const group = overview.groups.find((g) => g.projectId === project.id) ?? null;
  const rows = await listStacks(project.id, db);
  const summaries = new Map((group?.stacks ?? []).map((s) => [s.id, s]));
  return {
    project,
    group,
    stacks: rows.map((s) => ({ ...toStackView(s), summary: summaries.get(s.id) ?? null })),
    demoMode: overview.demoMode,
    docker: overview.docker,
  };
}

export interface StackDetail {
  stack: StackView;
  project: Project;
  summary: StackSummary | null;
  containers: ContainerSummary[];
  deployments: DeploymentView[];
}

export async function loadStackDetail(id: string, deps: StackDeps = {}): Promise<StackDetail> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(id, db);
  const project = await resolveProject(stack.projectId, db);
  const overview = await loadGroups(db, deps.docker ?? getDocker());
  const group = overview.groups.find((g) => g.projectId === project.id);
  const summary = group?.stacks.find((s) => s.id === id) ?? null;
  const containers = (group?.containers ?? []).filter((c) => workloadKey(c) === stack.composeProject);
  const recent = await listStackDeployments(id, { limit: 10 }, db);
  return { stack: toStackView(stack), project, summary, containers, deployments: recent.map(toDeploymentView) };
}

// ---------------------------------------------------------------------------
// Naming
// ---------------------------------------------------------------------------

async function uniqueStackSlug(db: Db, projectId: string, name: string): Promise<string> {
  const base = slugify(name) || "stack";
  const taken = new Set(
    (await db.select({ slug: stacks.slug }).from(stacks).where(eq(stacks.projectId, projectId))).map((r) => r.slug),
  );
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${randomUUID().slice(0, 6)}`;
}

/**
 * `<project-slug>` for a project's first stack, else `<project-slug>-<stack-slug>`,
 * normalized per docker rules and unique across stacks and live compose labels.
 */
export async function deriveComposeProject(
  db: Db,
  project: Pick<Project, "id" | "slug">,
  stackSlug: string,
  docker: DockerClient | null | undefined,
): Promise<string> {
  const existing = await db.select({ id: stacks.id }).from(stacks).where(eq(stacks.projectId, project.id)).limit(1);
  const base = normalizeComposeProjectName(existing.length === 0 ? project.slug : `${project.slug}-${stackSlug}`);
  const takenRows = await db.select({ cp: stacks.composeProject }).from(stacks);
  const taken = new Set(takenRows.map((r) => r.cp));
  if (docker) {
    try {
      for (const c of await docker.listContainers()) {
        const key = workloadKey(c);
        if (key) taken.add(key);
      }
    } catch {
      /* docker unreachable: DB uniqueness still holds */
    }
  }
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${randomUUID().slice(0, 6)}`;
}

// ---------------------------------------------------------------------------
// Projects (v3)
// ---------------------------------------------------------------------------

export const createEmptyProjectSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(60),
  icon: z.string().trim().max(40).nullish(),
  description: z.string().trim().max(500).nullish(),
});

export async function createProject(
  input: z.infer<typeof createEmptyProjectSchema>,
  deps: StackDeps = {},
): Promise<Project> {
  const db = deps.db ?? getDb();
  const now = new Date();
  const project: Project = {
    id: randomUUID(),
    name: input.name,
    slug: await uniqueSlug(db, input.name),
    kind: "folder",
    composePath: null,
    composeProject: null,
    description: input.description || null,
    icon: input.icon || null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(projects).values(project);
  await writeAudit({ userId: deps.userId ?? null, action: "project.create", target: project.name, details: { id: project.id, kind: "empty" } }, db);
  return project;
}

// ---------------------------------------------------------------------------
// Stacks
// ---------------------------------------------------------------------------

const stackName = z.string().trim().min(1, "Name is required.").max(60);

export const createStackSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("inline"),
    name: stackName.optional(),
    compose: z.string().min(1, "Compose content is required.").max(MAX_COMPOSE_BYTES),
    env: z.union([z.string().max(MAX_ENV_BYTES), z.array(z.object({ key: z.string().min(1).max(256), value: z.string().max(8192) })).max(500)]).optional(),
    deploy: z.boolean().optional(),
  }),
  z.object({
    source: z.literal("template"),
    name: stackName.optional(),
    templateId: z.string().trim().min(1).max(100),
    compose: z.string().min(1).max(MAX_COMPOSE_BYTES),
    env: z.union([z.string().max(MAX_ENV_BYTES), z.array(z.object({ key: z.string().min(1).max(256), value: z.string().max(8192) })).max(500)]).optional(),
    /** Extra files the template mounts (relative paths inside the stack dir). */
    mounts: z.array(z.object({ filePath: z.string().min(1).max(300), content: z.string().max(MAX_COMPOSE_BYTES) })).max(50).optional(),
    deploy: z.boolean().optional(),
  }),
  z.object({
    source: z.literal("local"),
    name: stackName.optional(),
    composePath: z.string().trim().min(1).max(4096).optional(),
    composeProject: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/, "Invalid compose project name.").optional(),
  }),
  z.object({
    source: z.literal("git"),
    name: stackName.optional(),
    integrationId: z.string().trim().min(1).max(100),
    repo: z.string().trim().regex(/^[^\s/]+\/[^\s/]+$/, "Use the owner/repo form.").max(300),
    branch: z.string().trim().min(1).max(200),
    /** Repo-root-relative path of the compose file (posix separators). */
    composeFile: z
      .string()
      .trim()
      .min(1, "Pick the compose file.")
      .max(300)
      .refine((p) => !p.startsWith("/") && !p.split("/").some((s) => s === ".." || s === ""), "Use a path inside the repo, like compose.yaml."),
    env: z.union([z.string().max(MAX_ENV_BYTES), z.array(z.object({ key: z.string().min(1).max(256), value: z.string().max(8192) })).max(500)]).optional(),
    /** Redeploy automatically on webhook pushes. Default true. */
    autoDeploy: z.boolean().optional(),
    /** Poll the remote head every N minutes. 0/null = off. */
    pollIntervalMin: z.number().int().min(0).max(1440).nullish(),
    deploy: z.boolean().optional(),
  }),
]);

export type CreateStackInput = z.infer<typeof createStackSchema>;

function safeMountPath(dir: string, rel: string): string {
  const cleaned = rel.replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!cleaned || cleaned.split("/").some((p) => p === ".." ) || path.isAbsolute(cleaned)) {
    throw new ServiceError(400, `Mount path "${rel}" must be a relative path inside the stack folder.`, { field: "mounts" });
  }
  const abs = path.resolve(dir, cleaned);
  if (!isInside(abs, dir)) {
    throw new ServiceError(400, `Mount path "${rel}" must stay inside the stack folder.`, { field: "mounts" });
  }
  return abs;
}

export async function createStack(projectIdOrSlug: string, input: CreateStackInput, deps: StackDeps = {}): Promise<Stack> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(projectIdOrSlug, db);
  const docker = deps.docker === undefined ? safeDocker() : deps.docker;
  const now = new Date();

  if (input.source === "git") {
    return createGitStack(project, input, deps, db, docker, now);
  }

  if (input.source === "local") {
    let composePath: string | null = null;
    let composeProject = input.composeProject;
    let name = input.name;
    if (input.composePath) {
      const info = await inspectComposeFile(input.composePath).catch((err: unknown) => {
        // With an explicit compose project name the path may point at a file
        // Home can't read yet (e.g. a host path not mounted into the Home
        // container). Keep it: grouping works off the label and the compose
        // view already reports a missing file gracefully.
        if (
          input.composeProject &&
          err instanceof ServiceError &&
          (err.code === "file_missing" || err.code === "file_unreadable")
        ) {
          return null;
        }
        throw err;
      });
      composePath = path.resolve(input.composePath);
      composeProject ??= info?.composeProject;
    }
    if (!composeProject) {
      throw new ServiceError(400, "Provide a compose file path or a compose project name.", { field: "composePath" });
    }
    const dup = await db.select({ id: stacks.id }).from(stacks).where(eq(stacks.composeProject, composeProject)).limit(1);
    if (dup.length > 0) {
      throw new ServiceError(409, `The compose project "${composeProject}" already belongs to a stack.`, {
        code: "duplicate_compose_project",
        field: "composeProject",
      });
    }
    name ??= composeProject;
    const stack: Stack = {
      id: randomUUID(),
      projectId: project.id,
      name,
      slug: await uniqueStackSlug(db, project.id, name),
      composeProject,
      source: "local",
      composePath,
      managed: false,
      templateId: null,
      git: null,
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(stacks).values(stack);
    await db.update(projects).set({ kind: "compose", updatedAt: now }).where(eq(projects.id, project.id));
    await writeAudit({ userId: deps.userId ?? null, action: "stack.create", target: `${project.name}/${stack.name}`, details: { id: stack.id, source: "local", composeProject, composePath } }, db);
    return stack;
  }

  // Managed: inline or template.
  const envText = envToText(input.env);
  assertValidCompose(input.compose, envText);
  const name = input.name ?? (input.source === "template" ? input.templateId : "main");
  const slug = await uniqueStackSlug(db, project.id, name);
  const composeProject = await deriveComposeProject(db, project, slug, docker);
  const dir = managedStackDir(project.slug, slug, deps.dataDir);
  const composePath = path.join(dir, COMPOSE_FILE);
  await fs.mkdir(dir, { recursive: true });
  if (input.source === "template") {
    for (const m of input.mounts ?? []) await writeAtomic(safeMountPath(dir, m.filePath), m.content);
  }
  await writeAtomic(path.join(dir, ".env"), envText, { mode: 0o600 });
  await writeAtomic(composePath, input.compose);

  const stack: Stack = {
    id: randomUUID(),
    projectId: project.id,
    name,
    slug,
    composeProject,
    source: input.source as StackSource,
    composePath,
    managed: true,
    templateId: input.source === "template" ? input.templateId : null,
    git: null,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db.insert(stacks).values(stack);
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  await db.update(projects).set({ kind: "compose", updatedAt: now }).where(eq(projects.id, project.id));
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "stack.create",
      target: `${project.name}/${stack.name}`,
      // Env keys only: values may be secrets.
      details: { id: stack.id, source: stack.source, composeProject, templateId: stack.templateId, envKeys: parseEnv(envText).map((e) => e.key) },
    },
    db,
  );
  return stack;
}

/**
 * Git-sourced stack: validates the repo/branch/compose file through the
 * provider, clones into `<dir>/src` (composePath = `<dir>/src/<composeFile>`),
 * writes `.env` inside the checkout (kept untracked + preserved across
 * checkouts), and generates a webhook secret. When HOME_PUBLIC_URL is set the
 * provider webhook is registered up front; a failure aborts the create.
 */
async function createGitStack(
  project: Project,
  input: Extract<CreateStackInput, { source: "git" }>,
  deps: StackDeps,
  db: Db,
  docker: DockerClient | null,
  now: Date,
): Promise<Stack> {
  let provider: GitProvider;
  let token: string | null = null;
  if (deps.git?.provider) {
    provider = deps.git.provider;
  } else {
    const secret = await getIntegrationSecret(input.integrationId, db);
    token = secret.token;
    provider = await getGitProvider(secret.integration, token, { fetch: deps.git?.fetch, demo: deps.git?.demo });
  }

  const repo = await provider.getRepository(input.repo);
  try {
    await provider.getLatestCommit(input.repo, input.branch);
  } catch (err) {
    if (err instanceof ServiceError && err.status === 404) {
      throw new ServiceError(400, `The branch "${input.branch}" does not exist on ${input.repo}.`, {
        code: "branch_not_found",
        field: "branch",
        hint: "Pick a branch that exists on the repository.",
      });
    }
    throw err;
  }
  let file;
  try {
    file = await provider.getFile(input.repo, input.composeFile, input.branch);
  } catch (err) {
    if (err instanceof ServiceError && err.status === 404) {
      throw new ServiceError(400, `${input.composeFile} was not found on ${input.repo}@${input.branch}.`, {
        code: "compose_not_found",
        field: "composeFile",
        hint: "Pick a compose file that exists on that branch.",
      });
    }
    throw err;
  }
  const envText = envToText(input.env);
  const v = validateComposeText(file.content, envText);
  if (!v.ok) {
    throw new ServiceError(400, `${input.composeFile} is not a valid compose file: ${v.error!.message}`, {
      code: v.error!.code,
      hint: v.error!.hint ?? "Fix the file in the repo, or pick another one.",
      field: "composeFile",
    });
  }

  const name = input.name ?? repo.name;
  const slug = await uniqueStackSlug(db, project.id, name);
  const composeProject = await deriveComposeProject(db, project, slug, docker);
  const dir = managedStackDir(project.slug, slug, deps.dataDir);
  const stackId = randomUUID();

  await fs.mkdir(dir, { recursive: true });
  const result = await checkoutStackRepo({
    stackDir: dir,
    composeFile: input.composeFile,
    cloneUrl: repo.cloneUrl,
    branch: input.branch,
    token,
    kind: provider.kind,
    repoFullName: input.repo,
    demo: provider.demo === true,
  });
  await writeAtomic(envPathFor(dir, input.composeFile), envText, { mode: 0o600 });

  const webhookSecret = randomBytes(32).toString("hex");
  const publicUrl = process.env.HOME_PUBLIC_URL?.replace(/\/+$/, "");
  if (publicUrl) {
    try {
      await provider.createWebhook(input.repo, {
        url: `${publicUrl}/api/webhooks/git/${stackId}`,
        events: ["push"],
        secret: webhookSecret,
      });
    } catch (err) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      const msg = err instanceof Error ? err.message : String(err);
      throw new ServiceError(502, `Home couldn't create the webhook on ${provider.displayName}: ${msg}`, {
        code: "webhook_failed",
        hint: "Check that the token can manage webhooks on this repository — or remove HOME_PUBLIC_URL and set the hook up yourself after the stack exists (the URL and secret are on the stack's Git card).",
      });
    }
  }

  const stack: Stack = {
    id: stackId,
    projectId: project.id,
    name,
    slug,
    composeProject,
    source: "git",
    composePath: result.composePath,
    managed: true,
    templateId: null,
    git: {
      integrationId: input.integrationId,
      repo: input.repo,
      branch: input.branch,
      composeFile: input.composeFile,
      autoDeploy: input.autoDeploy !== false,
      pollIntervalMin: input.pollIntervalMin ? input.pollIntervalMin : null,
      webhookSecretEnc: encryptSecret(webhookSecret),
      lastCommitSha: result.sha,
      lastCheckedAt: null,
    },
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db.insert(stacks).values(stack);
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  await db.update(projects).set({ kind: "compose", updatedAt: now }).where(eq(projects.id, project.id));
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "stack.create",
      target: `${project.name}/${stack.name}`,
      details: { id: stack.id, source: "git", composeProject, repo: input.repo, branch: input.branch, composeFile: input.composeFile, envKeys: parseEnv(envText).map((e) => e.key) },
    },
    db,
  );
  return stack;
}

function safeDocker(): DockerClient | null {
  try {
    return getDocker();
  } catch {
    return null;
  }
}

export interface CreateProjectWithStackInput {
  name: string;
  icon?: string | null;
  description?: string | null;
  stack: Extract<CreateStackInput, { source: "inline" | "template" }>;
}

/** Create a project and its first managed stack; rolls the project back if the stack fails. */
export async function createProjectWithStack(
  input: CreateProjectWithStackInput,
  deps: StackDeps = {},
): Promise<{ project: Project; stack: Stack }> {
  const db = deps.db ?? getDb();
  // Validate before creating anything so a bad file leaves no empty project behind.
  assertValidCompose(input.stack.compose, envToText(input.stack.env));
  const project = await createProject({ name: input.name, icon: input.icon, description: input.description }, deps);
  try {
    const stack = await createStack(project.id, { ...input.stack, name: input.stack.name ?? "main" }, deps);
    return { project: { ...project, kind: "compose" }, stack };
  } catch (err) {
    await db.delete(projects).where(eq(projects.id, project.id));
    throw err;
  }
}

export const updateStackSchema = z.object({
  name: stackName.optional(),
  composePath: z.string().trim().min(1).max(4096).nullish(),
});

export async function updateStack(id: string, patch: z.infer<typeof updateStackSchema>, deps: StackDeps = {}): Promise<Stack> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(id, db);
  const set: Partial<Stack> = { updatedAt: new Date() };
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.composePath !== undefined) {
    if (stack.managed) {
      throw new ServiceError(400, "Managed stacks keep their compose file inside Home's data folder.", { field: "composePath" });
    }
    if (patch.composePath === null) set.composePath = null;
    else {
      await inspectComposeFile(patch.composePath);
      set.composePath = path.resolve(patch.composePath);
    }
  }
  await db.update(stacks).set(set).where(eq(stacks.id, id));
  await writeAudit({ userId: deps.userId ?? null, action: "stack.update", target: stack.name, details: { id, fields: Object.keys(patch) } }, db);
  return { ...stack, ...set };
}

// ---------------------------------------------------------------------------
// Compose content
// ---------------------------------------------------------------------------

export interface StackCompose {
  content: string;
  path: string | null;
  validation: ComposeValidation;
}

async function readEnvTextFor(composePath: string): Promise<string> {
  return fs.readFile(path.join(path.dirname(composePath), ".env"), "utf8").catch(() => "");
}

export async function getStackCompose(id: string, deps: StackDeps = {}): Promise<StackCompose> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(id, db);
  if (!stack.composePath) {
    return {
      content: "",
      path: null,
      validation: { ok: false, error: { code: "file_missing", message: "This stack has no compose file.", hint: "Point the stack at its compose file to edit it here." } },
    };
  }
  const content = await fs.readFile(stack.composePath, "utf8").catch(() => null);
  if (content === null) {
    return {
      content: "",
      path: stack.composePath,
      validation: { ok: false, error: { code: "file_missing", message: `The compose file ${stack.composePath} was not found.`, hint: "Check that the file still exists." } },
    };
  }
  return { content, path: stack.composePath, validation: validateComposeText(content, await readEnvTextFor(stack.composePath)) };
}

export const putComposeSchema = z.object({
  content: z.string().min(1, "Compose content is required.").max(MAX_COMPOSE_BYTES),
});

/** Validate, keep the previous file as compose.yaml.bak, write atomically. */
export async function updateStackCompose(id: string, content: string, deps: StackDeps = {}): Promise<StackCompose> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(id, db);
  if (!stack.composePath) {
    throw new ServiceError(400, "This stack has no compose file.", { code: "no_compose_file", hint: "Point the stack at its compose file first." });
  }
  const envText = await readEnvTextFor(stack.composePath);
  assertValidCompose(content, envText);
  await writeAtomic(stack.composePath, content, { backup: true });
  await db.update(stacks).set({ updatedAt: new Date() }).where(eq(stacks.id, id));
  await writeAudit({ userId: deps.userId ?? null, action: "stack.compose.update", target: stack.name, details: { id, bytes: Buffer.byteLength(content) } }, db);
  return { content, path: stack.composePath, validation: validateComposeText(content, envText) };
}

// ---------------------------------------------------------------------------
// Environment (.env next to the compose file)
// ---------------------------------------------------------------------------

export async function getStackEnv(id: string, deps: StackDeps = {}): Promise<{ vars: EnvEntry[]; path: string }> {
  const stack = await getStackOr404(id, deps.db ?? getDb());
  if (!stack.composePath) throw new ServiceError(400, "This stack has no compose file.", { code: "no_compose_file" });
  const envPath = path.join(path.dirname(stack.composePath), ".env");
  return { vars: parseEnv(await fs.readFile(envPath, "utf8").catch(() => "")), path: envPath };
}

export async function putStackEnv(id: string, vars: EnvEntry[], deps: StackDeps = {}): Promise<{ vars: EnvEntry[]; path: string }> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(id, db);
  if (!stack.composePath) throw new ServiceError(400, "This stack has no compose file.", { code: "no_compose_file" });
  envToText(vars); // validates keys / duplicates
  const envPath = path.join(path.dirname(stack.composePath), ".env");
  const original = await fs.readFile(envPath, "utf8").catch(() => "");
  await writeAtomic(envPath, updateEnvText(original, vars), { mode: 0o600 });
  await writeAudit({ userId: deps.userId ?? null, action: "stack.env.update", target: stack.name, details: { id, keys: vars.map((v) => v.key) } }, db);
  return { vars, path: envPath };
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export const deleteStackSchema = z.object({
  down: z.boolean().optional(),
  removeVolumes: z.boolean().optional(),
});

export async function deleteStack(
  id: string,
  opts: z.infer<typeof deleteStackSchema>,
  deps: StackDeps = {},
): Promise<{ removedFiles: boolean }> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(id, db);
  const active = await db
    .select({ id: deployments.id })
    .from(deployments)
    .where(and(eq(deployments.stackId, id), inArray(deployments.status, ["queued", "running"])));
  if (active.some((d) => isDeploymentActive(d.id))) {
    throw new ServiceError(409, "A deployment is still running for this stack.", {
      code: "deployment_active",
      hint: "Wait for it to finish or cancel it, then delete the stack.",
    });
  }

  if ((opts.down || opts.removeVolumes) && stack.composePath) {
    const runner = deps.runner ?? getComposeRunner();
    try {
      await runner.down(
        {
          composeProject: stack.composeProject,
          composePath: stack.composePath,
          ...(stack.managed ? { projectDirectory: toHostPath(path.dirname(stack.composePath)) } : {}),
        },
        { volumes: opts.removeVolumes === true, signal: AbortSignal.timeout(5 * 60_000) },
      );
    } catch (err) {
      if (err instanceof ComposeRunError && err.code !== "file_missing") {
        throw new ServiceError(502, `Could not stop the stack: ${err.message}`, { code: err.code, hint: err.hint });
      }
      if (!(err instanceof ComposeRunError)) throw err;
    }
  }

  await db.delete(stacks).where(eq(stacks.id, id));

  let removedFiles = false;
  if (stack.managed && stack.composePath) {
    const dir = path.dirname(stack.composePath);
    // Only ever delete inside HOME_DATA_DIR/projects; never a user's local files.
    if (isInside(dir, managedRoot(deps.dataDir))) {
      await fs.rm(dir, { recursive: true, force: true });
      removedFiles = true;
    }
  }
  await writeAudit(
    { userId: deps.userId ?? null, action: "stack.delete", target: stack.name, details: { id, composeProject: stack.composeProject, down: !!opts.down, removeVolumes: !!opts.removeVolumes, removedFiles } },
    db,
  );
  return { removedFiles };
}
