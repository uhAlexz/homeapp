import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { asc, eq, sql } from "drizzle-orm";
import { parse } from "yaml";
import { z } from "zod";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import {
  deployments,
  domains,
  projectContainers,
  projects,
  stacks,
  type Deployment,
  type Project,
  type Stack,
} from "@/lib/db/schema";
import { getDocker, type DockerClient } from "@/lib/docker";
import type {
  ContainerStats,
  ContainerSummary,
  DeploymentBrief,
  GroupDomain,
  LogLine,
  ProjectGroup,
} from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { runPool } from "@/lib/pool";
import {
  dockerUnreachableMessage,
  isDockerUnreachable,
} from "@/app/api/debloat/service";
import {
  envPathFor,
  readEnvFile,
  validateEnvKey,
  writeEnvFile,
  type EnvEntry,
} from "./env-file";
import { groupContainers } from "./grouping";

export { ServiceError };

const MAX_COMPOSE_BYTES = 1_000_000;
const MAX_ENV_VARS = 500;
const MAX_ENV_VALUE = 8_192;
const COMPOSE_FILE_NAMES = new Set([
  "compose.yaml",
  "compose.yml",
  "docker-compose.yaml",
  "docker-compose.yml",
]);

// ---------------------------------------------------------------------------
// Stats: stale-while-revalidate. Cached values are served immediately — even
// when stale — while a single-flight background refresh refills stale entries.
// Never-seen ids (cold start, newly discovered containers) get one bounded
// inline fill (~8 in flight, ~2.5s deadline) so the first paint isn't all
// nulls. A 2.5s per-call timeout keeps one slow container from stalling either
// path; unreachable/slow calls resolve to null.
// ---------------------------------------------------------------------------

const STATS_TTL_MS = 2_000;
const STATS_TIMEOUT_MS = 2_500;
const STATS_FILL_DEADLINE_MS = 2_500;
const STATS_CONCURRENCY = 8;
const statsCache = new Map<string, { at: number; value: ContainerStats | null }>();
let statsInflight: Promise<unknown> | null = null;

export function invalidateStatsCache(id?: string): void {
  if (id) statsCache.delete(id);
  else statsCache.clear();
}

/** One stats call, cached under any outcome (including timeout → null). */
async function fetchStats(client: DockerClient, id: string, timeoutMs = STATS_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      client.getStats(id).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(1, timeoutMs));
      }),
    ]);
    statsCache.set(id, { at: Date.now(), value });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Fire-and-forget single-flight revalidation of stale or missing entries. */
function revalidateStats(client: DockerClient, ids: string[]): void {
  if (statsInflight) return; // one refresh at a time, process-wide
  const stale = ids.filter((id) => {
    const hit = statsCache.get(id);
    return !hit || Date.now() - hit.at >= STATS_TTL_MS;
  });
  if (stale.length === 0) return;
  statsInflight = runPool(stale, STATS_CONCURRENCY, (id) => fetchStats(client, id))
    .catch(() => {})
    .finally(() => {
      statsInflight = null;
    });
}

/**
 * Stats map for `ids` from the cache (stale values included; missing → null).
 * Ids with no cached entry get one bounded inline fill; ids that can't be
 * fetched within the deadline are left for the background refresh so this
 * never blocks the page.
 */
async function collectStats(client: DockerClient, ids: string[]): Promise<Record<string, ContainerStats | null>> {
  const missing = ids.filter((id) => !statsCache.has(id));
  if (missing.length > 0 && !statsInflight) {
    const deadline = Date.now() + STATS_FILL_DEADLINE_MS;
    statsInflight = runPool(missing, STATS_CONCURRENCY, async (id) => {
      const remaining = deadline - Date.now();
      if (remaining > 0) await fetchStats(client, id, Math.min(STATS_TIMEOUT_MS, remaining));
    })
      .catch(() => {})
      .finally(() => {
        statsInflight = null;
      });
    await statsInflight;
  }
  revalidateStats(client, ids);
  return Object.fromEntries(ids.map((id) => [id, statsCache.get(id)?.value ?? null] as const));
}

/**
 * Instant per-container stats snapshot for `GET /api/stats` — serves whatever
 * the cache holds (stale included, missing → null) and kicks a single-flight
 * background revalidation so the next poll lands on fresh values. Never
 * blocks: the one docker call is `listContainers` for the running id set.
 */
export async function liveStats(client: DockerClient): Promise<{
  at: number;
  stats: Record<string, ContainerStats | null>;
}> {
  const containers = await client.listContainers();
  const running = containers.filter((c) => c.state === "running");
  const ids = running.map((c) => c.id);
  revalidateStats(client, ids);
  return {
    at: Date.now(),
    stats: Object.fromEntries(ids.map((id) => [id, statsCache.get(id)?.value ?? null] as const)),
  };
}

// ---------------------------------------------------------------------------
// loadGroups
// ---------------------------------------------------------------------------

export interface ProjectsOverview {
  groups: ProjectGroup[];
  demoMode: boolean;
  docker: { reachable: boolean; message?: string };
}

export async function loadGroups(
  db: Db = getDb(),
  client: DockerClient = getDocker(),
): Promise<ProjectsOverview> {
  let containers: ContainerSummary[] = [];
  let docker: ProjectsOverview["docker"] = { reachable: true };
  try {
    containers = await client.listContainers();
  } catch (err) {
    docker = {
      reachable: false,
      message:
        client.mode === "docker" && isDockerUnreachable(err)
          ? dockerUnreachableMessage()
          : err instanceof Error && err.message
            ? err.message
            : "Docker request failed",
    };
  }

  const running = containers.filter((c) => c.state === "running");
  const stats = await collectStats(client, running.map((c) => c.id));

  const [projectRows, assignmentRows, stackRows, latestRows, domainRows] = await Promise.all([
    db.select().from(projects),
    db.select().from(projectContainers),
    db.select().from(stacks).orderBy(asc(stacks.createdAt)),
    latestDeploymentRows(db),
    db.select().from(domains),
  ]);

  // Domains belong to stacks; the grid wants them per project.
  const projectOfStack = new Map(stackRows.map((s) => [s.id, s.projectId]));
  const domainsByProject = new Map<string, GroupDomain[]>();
  for (const d of domainRows) {
    const projectId = projectOfStack.get(d.stackId);
    if (!projectId) continue;
    const list = domainsByProject.get(projectId) ?? [];
    list.push({
      provider: d.provider,
      hostname: d.hostname,
      hostPort: d.hostPort,
      path: d.path,
      status: d.status,
    });
    domainsByProject.set(projectId, list);
  }

  return {
    groups: groupContainers({
      containers,
      stats,
      projects: projectRows,
      assignments: assignmentRows,
      stacks: stackRows,
      latestDeployments: Object.fromEntries(latestRows.map((d) => [d.stackId, toDeploymentBrief(d)])),
      domainsByProject,
    }),
    demoMode: client.mode === "demo",
    docker,
  };
}

export function toDeploymentBrief(d: Deployment): DeploymentBrief {
  return {
    id: d.id,
    status: d.status,
    trigger: d.trigger,
    summary: d.summary,
    startedAt: d.startedAt.toISOString(),
    finishedAt: d.finishedAt ? d.finishedAt.toISOString() : null,
  };
}

/** Most recent deployment per stack (one row per stack). */
export async function latestDeploymentRows(db: Db): Promise<Deployment[]> {
  return db
    .select()
    .from(deployments)
    .where(
      sql`${deployments.startedAt} = (SELECT MAX(d2.started_at) FROM deployments d2 WHERE d2.stack_id = ${deployments.stackId})`,
    );
}

// ---------------------------------------------------------------------------
// Compose file inspection / project creation
// ---------------------------------------------------------------------------

function normalizeComposeName(dirName: string): string {
  const cleaned = dirName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
  return cleaned || "project";
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "project";
}

export async function uniqueSlug(db: Db, name: string): Promise<string> {
  const base = slugify(name);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const existing = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.slug, candidate))
      .limit(1);
    if (existing.length === 0) return candidate;
  }
  return `${base}-${randomUUID().slice(0, 8)}`;
}

export interface ComposeInfo {
  composeProject: string;
  servicesCount: number;
}

export async function inspectComposeFile(composePath: string): Promise<ComposeInfo> {
  if (!path.isAbsolute(composePath)) {
    throw new ServiceError(400, "Compose path must be absolute.");
  }
  if (!COMPOSE_FILE_NAMES.has(path.basename(composePath).toLowerCase())) {
    throw new ServiceError(
      400,
      "Compose file must be named compose.yaml, compose.yml, docker-compose.yaml or docker-compose.yml.",
    );
  }
  const stat = await fs.stat(composePath).catch(() => null);
  if (!stat?.isFile()) {
    throw new ServiceError(400, "Compose file does not exist.", { code: "file_missing" });
  }
  if (stat.size > MAX_COMPOSE_BYTES) {
    throw new ServiceError(400, "Compose file is larger than 1 MB.");
  }
  const text = await fs.readFile(composePath, "utf8").catch((err: unknown) => {
    throw new ServiceError(400, `Compose file is not readable: ${err instanceof Error ? err.message : String(err)}`, {
      code: "file_unreadable",
    });
  });
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    throw new ServiceError(400, "Compose file is not valid YAML.");
  }
  const services =
    doc && typeof doc === "object" ? (doc as Record<string, unknown>).services : undefined;
  const count =
    services && typeof services === "object" && !Array.isArray(services)
      ? Object.keys(services).length
      : 0;
  if (count === 0) {
    throw new ServiceError(400, "Compose file has no services.");
  }
  const topName =
    doc && typeof doc === "object" && typeof (doc as Record<string, unknown>).name === "string"
      ? ((doc as Record<string, unknown>).name as string).trim()
      : "";
  return {
    composeProject: topName
      ? normalizeComposeName(topName)
      : normalizeComposeName(path.basename(path.dirname(composePath))),
    servicesCount: count,
  };
}

export const createProjectSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("folder"),
    name: z.string().trim().min(1, "Name is required.").max(60),
    description: z.string().trim().max(500).optional(),
    icon: z.string().trim().max(40).nullish(),
  }),
  z.object({
    type: z.literal("compose"),
    name: z.string().trim().min(1).max(60).optional(),
    composePath: z.string().trim().min(1).max(4096).optional(),
    composeProject: z
      .string()
      .trim()
      .regex(/^[a-z0-9_-]{1,100}$/, "Invalid compose project name.")
      .optional(),
    icon: z.string().trim().max(40).nullish(),
  }),
]);

export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export async function createProject(
  input: CreateProjectInput,
  opts: { userId: string | null; db?: Db },
): Promise<Project> {
  const db = opts.db ?? getDb();
  const now = new Date();

  if (input.type === "folder") {
    const project: Project = {
      id: randomUUID(),
      name: input.name,
      slug: await uniqueSlug(db, input.name),
      kind: "folder",
      composePath: null,
      composeProject: null,
      description: input.description ?? null,
      icon: input.icon ?? null,
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(projects).values(project);
    await writeAudit(
      { userId: opts.userId, action: "project.create", target: project.name, details: { kind: "folder" } },
      db,
    );
    return project;
  }

  // Compose: either a full import (composePath) or registering an auto group
  // by its composeProject label (composePath optional).
  let composePath: string | null = null;
  let composeProject: string | undefined;
  let name = input.name ?? "";

  if (input.composePath) {
    const info = await inspectComposeFile(input.composePath).catch((err: unknown) => {
      // With an explicit compose project name the path may point at a file
      // Home can't read (e.g. a swarm service or a host path not mounted into
      // the Home container). Keep it: grouping works off the label.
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
    composeProject = input.composeProject ?? info?.composeProject;
    if (!composeProject) throw new ServiceError(400, "Compose file has no project name.");
    if (!name) name = composeProject;
  } else if (input.composeProject) {
    composeProject = input.composeProject;
    if (!name) name = composeProject;
  } else {
    throw new ServiceError(400, "Provide a composePath or a composeProject.");
  }

  const dup = await db
    .select({ id: stacks.id })
    .from(stacks)
    .where(eq(stacks.composeProject, composeProject))
    .limit(1);
  if (dup.length > 0) {
    throw new ServiceError(409, `A project for "${composeProject}" already exists.`, {
      code: "duplicate_compose_project",
    });
  }

  const project: Project = {
    id: randomUUID(),
    name,
    slug: await uniqueSlug(db, name),
    kind: "compose",
    composePath,
    composeProject,
    description: null,
    icon: input.icon ?? null,
    createdAt: now,
    updatedAt: now,
  };
  // Legacy columns are still written so v2 clients keep seeing them; grouping
  // uses the stack row.
  const stack: Stack = {
    id: randomUUID(),
    projectId: project.id,
    name: project.name,
    slug: slugify(composeProject),
    composeProject,
    source: "local",
    composePath,
    managed: false,
    templateId: null,
    git: null,
    createdAt: now,
    updatedAt: now,
  };
  db.transaction((tx) => {
    tx.insert(projects).values(project).run();
    tx.insert(stacks).values(stack).run();
  });
  await writeAudit(
    {
      userId: opts.userId,
      action: "project.create",
      target: project.name,
      details: { kind: "compose", composeProject, composePath },
    },
    db,
  );
  return project;
}

// ---------------------------------------------------------------------------
// Update / delete / assignments
// ---------------------------------------------------------------------------

export const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().trim().max(500).nullish(),
  icon: z.string().trim().max(40).nullish(),
});

export async function getProjectOr404(db: Db, id: string): Promise<Project> {
  const rows = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
  if (rows.length === 0) throw new ServiceError(404, "Project not found.");
  return rows[0];
}

export async function updateProject(
  id: string,
  patch: z.infer<typeof updateProjectSchema>,
  opts: { userId: string | null; db?: Db },
): Promise<Project> {
  const db = opts.db ?? getDb();
  const existing = await getProjectOr404(db, id);
  const set: Partial<Project> = { updatedAt: new Date() };
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.description !== undefined) set.description = patch.description || null;
  if (patch.icon !== undefined) set.icon = patch.icon || null;
  await db.update(projects).set(set).where(eq(projects.id, id));
  const updated = { ...existing, ...set };
  await writeAudit(
    { userId: opts.userId, action: "project.update", target: updated.name, details: { id } },
    db,
  );
  return updated;
}

export async function deleteProject(
  id: string,
  opts: { userId: string | null; db?: Db },
): Promise<void> {
  const db = opts.db ?? getDb();
  const existing = await getProjectOr404(db, id);
  // Removes only the Home record + assignments; containers are untouched.
  await db.delete(projects).where(eq(projects.id, id));
  await writeAudit(
    { userId: opts.userId, action: "project.delete", target: existing.name, details: { id } },
    db,
  );
}

export const setContainersSchema = z.object({
  containerNames: z.array(z.string().min(1).max(256)).max(500),
});

export async function setProjectContainers(
  id: string,
  containerNames: string[],
  opts: { userId: string | null; db?: Db; client?: DockerClient },
): Promise<void> {
  const db = opts.db ?? getDb();
  const project = await getProjectOr404(db, id);
  // v3: any project may hold manually assigned containers next to its stacks.
  const client = opts.client ?? getDocker();
  const known = new Set((await client.listContainers()).map((c) => c.name));
  const unknown = containerNames.filter((n) => !known.has(n));
  if (unknown.length > 0) {
    throw new ServiceError(400, `Unknown containers: ${unknown.join(", ")}`);
  }
  const unique = [...new Set(containerNames)];
  db.transaction((tx) => {
    tx.delete(projectContainers).where(eq(projectContainers.projectId, id)).run();
    for (const containerName of unique) {
      tx.insert(projectContainers).values({ projectId: id, containerName }).run();
    }
  });
  await writeAudit(
    {
      userId: opts.userId,
      action: "project.update",
      target: project.name,
      details: { id, assignedContainers: unique },
    },
    db,
  );
}

// ---------------------------------------------------------------------------
// Environment files
// ---------------------------------------------------------------------------

async function composeProjectForEnv(
  db: Db,
  id: string,
): Promise<{ project: Project; composePath: string }> {
  const project = await getProjectOr404(db, id);
  // v3: the project's first (oldest) stack with a compose file.
  const [stack] = await db
    .select()
    .from(stacks)
    .where(sql`${stacks.projectId} = ${id} AND ${stacks.composePath} IS NOT NULL`)
    .orderBy(asc(stacks.createdAt))
    .limit(1);
  if (!stack?.composePath) {
    throw new ServiceError(400, "Environment editing is only available for compose projects with a compose file.", {
      code: "no_compose_file",
    });
  }
  const stat = await fs.stat(stack.composePath).catch(() => null);
  if (!stat?.isFile()) {
    throw new ServiceError(404, "The compose file no longer exists.", { code: "file_missing" });
  }
  return { project, composePath: stack.composePath };
}

export interface ProjectEnv {
  vars: EnvEntry[];
  path: string;
}

export async function getProjectEnv(id: string, db: Db = getDb()): Promise<ProjectEnv> {
  const { composePath } = await composeProjectForEnv(db, id);
  return { vars: await readEnvFile(composePath), path: envPathFor(composePath) };
}

export const putEnvSchema = z.object({
  vars: z
    .array(
      z.object({
        key: z.string().min(1).max(256),
        value: z.string().max(MAX_ENV_VALUE),
      }),
    )
    .max(MAX_ENV_VARS),
});

export async function putProjectEnv(
  id: string,
  vars: EnvEntry[],
  opts: { userId: string | null; db?: Db },
): Promise<ProjectEnv> {
  const db = opts.db ?? getDb();
  const { project, composePath } = await composeProjectForEnv(db, id);
  const seen = new Set<string>();
  for (const v of vars) {
    if (!validateEnvKey(v.key)) {
      throw new ServiceError(400, `Invalid environment variable name: ${v.key}`);
    }
    if (v.value.length > MAX_ENV_VALUE) {
      throw new ServiceError(400, `Value for ${v.key} is too long.`);
    }
    if (seen.has(v.key)) {
      throw new ServiceError(400, `Duplicate environment variable: ${v.key}`);
    }
    seen.add(v.key);
  }
  await writeEnvFile(composePath, vars);
  // Keys only — values may hold secrets and must never reach the audit log.
  await writeAudit(
    {
      userId: opts.userId,
      action: "project.env.update",
      target: project.name,
      details: { id, keys: vars.map((v) => v.key) },
    },
    db,
  );
  return { vars, path: envPathFor(composePath) };
}

// ---------------------------------------------------------------------------
// Container actions + logs
// ---------------------------------------------------------------------------

export const CONTAINER_ACTIONS = ["start", "stop", "restart"] as const;
export type ContainerAction = (typeof CONTAINER_ACTIONS)[number];

export const containerActionSchema = z.object({
  action: z.enum(CONTAINER_ACTIONS),
  ids: z.array(z.string().min(1).max(256)).min(1).max(100),
});

export interface ContainerActionResult {
  id: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

function isNoOp(action: ContainerAction, state: string): boolean {
  if (action === "start") return state === "running";
  if (action === "stop") return state === "exited" || state === "created" || state === "dead";
  return false;
}

export async function runContainerAction(
  action: ContainerAction,
  ids: string[],
  opts: { userId: string | null; db?: Db; client?: DockerClient },
): Promise<{ results: ContainerActionResult[] }> {
  const db = opts.db ?? getDb();
  const client = opts.client ?? getDocker();
  const containers = await client.listContainers();
  const byKey = new Map<string, ContainerSummary>();
  for (const c of containers) {
    byKey.set(c.id, c);
    byKey.set(c.name, c);
  }

  const results: ContainerActionResult[] = [];
  const seen = new Set<string>();
  for (const rawId of ids) {
    const c = byKey.get(rawId);
    if (!c) {
      results.push({ id: rawId, ok: false, error: "Unknown container" });
      continue;
    }
    if (seen.has(c.id)) {
      results.push({ id: rawId, ok: true, skipped: true });
      continue;
    }
    seen.add(c.id);
    if (isNoOp(action, c.state)) {
      results.push({ id: c.id, ok: true, skipped: true });
      continue;
    }
    try {
      await client[action](c.id);
      invalidateStatsCache(c.id);
      results.push({ id: c.id, ok: true });
    } catch (err) {
      results.push({
        id: c.id,
        ok: false,
        error: err instanceof Error ? err.message : "Docker request failed",
      });
    }
  }

  await writeAudit(
    {
      userId: opts.userId,
      action: `container.${action}`,
      target: "docker",
      details: {
        results: results.map((r) => ({ id: r.id, ok: r.ok, skipped: r.skipped ?? false })),
      },
    },
    db,
  );
  return { results };
}

export const LOG_TAIL_MIN = 10;
export const LOG_TAIL_MAX = 2_000;

export function clampTail(tail: number | undefined): number {
  if (tail === undefined || Number.isNaN(tail)) return 200;
  return Math.min(LOG_TAIL_MAX, Math.max(LOG_TAIL_MIN, Math.floor(tail)));
}

// ANSI escape sequences (colors, cursor moves, erase-line) — docker logs from
// tty:true containers (e.g. itzg minecraft) carry them raw and render as junk.
const ANSI_ESCAPE = /[\x1b\x9b][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
// Control chars left after ANSI stripping (\r from itzg's line-erase, \x00-\x08 …); keep \t.
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g;

export async function containerLogs(
  id: string,
  tail: number | undefined,
  client: DockerClient = getDocker(),
  since?: number,
): Promise<{ lines: LogLine[] }> {
  const containers = await client.listContainers();
  const c = containers.find((x) => x.id === id || x.name === id);
  if (!c) throw new ServiceError(404, "Container not found.");
  const lines = await client.logs(c.id, { tail: clampTail(tail), ...(since !== undefined ? { since } : {}) });
  return { lines: lines.map((l) => ({ ...l, text: l.text.replace(ANSI_ESCAPE, "").replace(CONTROL_CHARS, "") })) };
}
