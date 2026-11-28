import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { toHostPath } from "@/lib/backups/config";
import { getComposeRunner } from "@/lib/compose";
import {
  ComposeRunError,
  type ComposeRunner,
  type ComposeRunOptions,
  type ComposeTarget,
} from "@/lib/compose/runner";
import { dataDir, getDb, type Db } from "@/lib/db/client";
import {
  deployments,
  domains,
  projects,
  stacks,
  type Deployment,
  type DeploymentStatus,
  type DeploymentTrigger,
  type Stack,
} from "@/lib/db/schema";
import { getDocker, type DockerClient } from "@/lib/docker";
import { workloadKey } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { gitSteps } from "@/lib/git/steps";
import { notify } from "@/lib/notifications/service";

/**
 * Deployment engine: an in-process queue (on globalThis so dev HMR and route
 * modules share it). One job per stack at a time, at most MAX_CONCURRENT jobs
 * overall. Every job logs timestamped lines to
 * HOME_DATA_DIR/deployments/<id>.log and keeps its `deployments` row current.
 */

export const MAX_CONCURRENT = 2;
export const INTERRUPTED_MESSAGE = "Home restarted during this deployment. Deploy again to finish.";
const TERMINAL: DeploymentStatus[] = ["success", "failed", "cancelled"];
const MAX_LOG_READ_BYTES = 256 * 1024;

export const DEPLOY_ACTIONS = ["deploy", "up", "down", "pull", "restart", "redeploy"] as const;
export type DeployAction = (typeof DEPLOY_ACTIONS)[number];

export interface DeploymentErrorInfo {
  code?: string;
  message: string;
  hint?: string;
}

export interface DeployLogLine {
  ts: string;
  stream: "stdout" | "stderr" | "system";
  text: string;
}

export interface DeployContext {
  deploymentId: string;
  stack: Stack;
  /** null when the stack has no compose file (e.g. a registered auto group). */
  target: ComposeTarget | null;
  runner: ComposeRunner;
  signal: AbortSignal;
  log: (text: string, stream?: DeployLogLine["stream"]) => void;
  /** Pass to runner calls: wires the abort signal and log streaming. */
  runOpts: ComposeRunOptions;
  /** Throws ServiceError when the stack has no compose file. */
  requireTarget(): ComposeTarget;
}

export interface DeployStep {
  name: string;
  /** May return a summary fragment for the deployment row. */
  run(ctx: DeployContext): Promise<string | void>;
}

export interface EnqueueInput {
  stackId: string;
  trigger: DeploymentTrigger;
  /** Default "deploy". Ignored when `steps` is given. */
  action?: DeployAction;
  steps?: DeployStep[];
  meta?: {
    summary?: string;
    commitSha?: string | null;
    commitMessage?: string | null;
    /** For `down`: also remove volumes. */
    removeVolumes?: boolean;
  };
}

export interface EngineDeps {
  db?: Db;
  runner?: ComposeRunner;
  docker?: DockerClient | null;
  /** Root for `deployments/<id>.log`. Default HOME_DATA_DIR. */
  dataDir?: string;
}

interface Job {
  id: string;
  stackId: string;
  steps: DeployStep[];
  metaSummary: string | null;
  actionSummary: string;
  db: Db;
  runner: ComposeRunner;
  docker: DockerClient;
  logFile: string;
  controller: AbortController;
  done: Promise<Deployment>;
  resolve: (d: Deployment) => void;
}

interface EngineState {
  queue: Job[];
  running: Map<string, Job>;
  runningStacks: Set<string>;
  maxConcurrent: number;
}

const g = globalThis as unknown as { __homeDeployEngine?: EngineState };

function state(): EngineState {
  g.__homeDeployEngine ??= { queue: [], running: new Map(), runningStacks: new Set(), maxConcurrent: MAX_CONCURRENT };
  return g.__homeDeployEngine;
}

/** Test hook: drop queue state (does not touch the DB). */
export function resetDeployEngineForTests(opts: { maxConcurrent?: number } = {}): void {
  for (const job of state().running.values()) job.controller.abort();
  g.__homeDeployEngine = {
    queue: [],
    running: new Map(),
    runningStacks: new Set(),
    maxConcurrent: opts.maxConcurrent ?? MAX_CONCURRENT,
  };
}

export function deploymentsDir(root: string = dataDir()): string {
  return path.join(root, "deployments");
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function serializeDeploymentError(info: DeploymentErrorInfo): string {
  return JSON.stringify(info);
}

export function parseDeploymentError(raw: string | null | undefined): DeploymentErrorInfo | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as DeploymentErrorInfo;
    if (v && typeof v.message === "string") return v;
  } catch {
    /* plain text */
  }
  return { message: raw };
}

function toErrorInfo(err: unknown): DeploymentErrorInfo {
  if (err instanceof ComposeRunError) return { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  if (err instanceof ServiceError) return { ...(err.code ? { code: err.code } : {}), message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  if (err instanceof Error) return { code: "internal", message: err.message || "Deployment failed." };
  return { code: "internal", message: "Deployment failed." };
}

/** API shape: the row with `error` parsed. */
export type DeploymentView = Omit<Deployment, "error" | "logPath"> & {
  error: DeploymentErrorInfo | null;
  /** True while queued/running in this process. */
  active: boolean;
};

export function toDeploymentView(d: Deployment): DeploymentView {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { logPath, error, ...rest } = d;
  return { ...rest, error: parseDeploymentError(error), active: isDeploymentActive(d.id) };
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function writeLogLine(file: string, line: DeployLogLine): void {
  const text = line.text.replace(/\r?\n/g, " ");
  try {
    fs.appendFileSync(file, `${line.ts}\t${line.stream}\t${text}\n`, "utf8");
  } catch (err) {
    console.error("deployment log write failed", err);
  }
}

function parseLogLine(raw: string): DeployLogLine {
  const a = raw.indexOf("\t");
  const b = a === -1 ? -1 : raw.indexOf("\t", a + 1);
  if (a === -1 || b === -1) return { ts: "", stream: "system", text: raw };
  const stream = raw.slice(a + 1, b);
  return {
    ts: raw.slice(0, a),
    stream: stream === "stdout" || stream === "stderr" ? stream : "system",
    text: raw.slice(b + 1),
  };
}

// ---------------------------------------------------------------------------
// Default steps
// ---------------------------------------------------------------------------

export const validateStep: DeployStep = {
  name: "Validate compose file",
  async run(ctx) {
    const res = await ctx.runner.config(ctx.requireTarget(), ctx.runOpts);
    if (!res.ok) throw new ComposeRunError(res.error);
    ctx.log(`Compose file is valid: ${res.model.services.map((s) => s.name).join(", ")}`, "system");
  },
};

export const pullStep: DeployStep = {
  name: "Pull images",
  async run(ctx) {
    await ctx.runner.pull(ctx.requireTarget(), ctx.runOpts);
    return "Pulled the latest images";
  },
};

export const upStep: DeployStep = {
  name: "Start containers",
  async run(ctx) {
    await ctx.runner.up(ctx.requireTarget(), { ...ctx.runOpts, removeOrphans: true });
    return "Containers are up";
  },
};

const restartStep: DeployStep = {
  name: "Restart containers",
  async run(ctx) {
    await ctx.runner.restart(ctx.requireTarget(), ctx.runOpts);
    return "Restarted";
  },
};

function downStep(removeVolumes: boolean): DeployStep {
  return {
    name: removeVolumes ? "Stop and remove containers and volumes" : "Stop and remove containers",
    async run(ctx) {
      await ctx.runner.down(ctx.requireTarget(), { ...ctx.runOpts, volumes: removeVolumes });
      return removeVolumes ? "Stopped and removed containers and volumes" : "Stopped and removed containers";
    },
  };
}

export function defaultSteps(
  stack: Pick<Stack, "managed" | "source">,
  action: DeployAction,
  opts: { removeVolumes?: boolean; db?: Db } = {},
): DeployStep[] {
  if (stack.source === "git" && (action === "deploy" || action === "redeploy")) {
    // [checkout, validate, pull, up] — the checkout step also refreshes
    // lastCommitSha + the deployment's commit fields.
    return gitSteps(stack, { db: opts.db });
  }
  switch (action) {
    case "deploy":
      return stack.managed ? [validateStep, pullStep, upStep] : [upStep];
    case "redeploy":
      return stack.managed ? [validateStep, pullStep, upStep] : [pullStep, upStep];
    case "up":
      return stack.managed ? [validateStep, upStep] : [upStep];
    case "pull":
      return [pullStep];
    case "restart":
      return [restartStep];
    case "down":
      return [downStep(opts.removeVolumes === true)];
  }
}

const ACTION_SUMMARY: Record<DeployAction, string> = {
  deploy: "Deployed",
  redeploy: "Redeployed",
  up: "Started",
  pull: "Pulled the latest images",
  restart: "Restarted",
  down: "Stopped and removed containers",
};

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

async function getStack(db: Db, id: string): Promise<Stack> {
  const rows = await db.select().from(stacks).where(eq(stacks.id, id)).limit(1);
  if (rows.length === 0) throw new ServiceError(404, "Stack not found.", { code: "not_found" });
  return rows[0];
}

async function getDeploymentRow(db: Db, id: string): Promise<Deployment | null> {
  const rows = await db.select().from(deployments).where(eq(deployments.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function enqueueDeployment(input: EnqueueInput, deps: EngineDeps = {}): Promise<Deployment> {
  const db = deps.db ?? getDb();
  const runner = deps.runner ?? getComposeRunner();
  const docker = deps.docker ?? getDocker();
  const stack = await getStack(db, input.stackId);
  const action = input.action ?? "deploy";
  const steps = input.steps ?? defaultSteps(stack, action, { removeVolumes: input.meta?.removeVolumes, db });

  const id = randomUUID();
  const dir = deploymentsDir(deps.dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, `${id}.log`);
  const row: Deployment = {
    id,
    stackId: stack.id,
    status: "queued",
    trigger: input.trigger,
    commitSha: input.meta?.commitSha ?? null,
    commitMessage: input.meta?.commitMessage ?? null,
    summary: input.meta?.summary ?? null,
    startedAt: new Date(),
    finishedAt: null,
    error: null,
    logPath: logFile,
  };
  await db.insert(deployments).values(row);
  writeLogLine(logFile, { ts: new Date().toISOString(), stream: "system", text: `Queued ${action} for ${stack.name} (${input.trigger})` });

  let resolve!: (d: Deployment) => void;
  const done = new Promise<Deployment>((r) => (resolve = r));
  const job: Job = {
    id,
    stackId: stack.id,
    steps,
    metaSummary: input.meta?.summary ?? null,
    actionSummary: ACTION_SUMMARY[action],
    db,
    runner,
    docker,
    logFile,
    controller: new AbortController(),
    done,
    resolve,
  };
  state().queue.push(job);
  pump();
  return row;
}

function pump(): void {
  const s = state();
  while (s.running.size < s.maxConcurrent) {
    const idx = s.queue.findIndex((j) => !s.runningStacks.has(j.stackId));
    if (idx === -1) return;
    const [job] = s.queue.splice(idx, 1);
    s.running.set(job.id, job);
    s.runningStacks.add(job.stackId);
    void runJob(job).finally(() => {
      s.running.delete(job.id);
      s.runningStacks.delete(job.stackId);
      pump();
    });
  }
}

async function finish(job: Job, status: DeploymentStatus, patch: Partial<Deployment>): Promise<Deployment> {
  await job.db
    .update(deployments)
    .set({ status, finishedAt: new Date(), ...patch })
    .where(eq(deployments.id, job.id));
  // The row may be gone if its stack/project was deleted mid-run.
  const row = (await getDeploymentRow(job.db, job.id)) ?? {
    id: job.id,
    stackId: job.stackId,
    status,
    trigger: "manual" as const,
    commitSha: null,
    commitMessage: null,
    summary: patch.summary ?? null,
    startedAt: new Date(),
    finishedAt: new Date(),
    error: patch.error ?? null,
    logPath: job.logFile,
  };
  job.resolve(row);
  return row;
}

/** Fire-and-forget event on terminal deploy status. Never lets a dead channel break the run. */
async function notifyDeployment(
  db: Db,
  stack: Stack | null,
  status: "success" | "failed",
  info?: DeploymentErrorInfo | null,
): Promise<void> {
  try {
    const stackName = stack?.name ?? "a stack";
    let href: string | null = null;
    if (stack) {
      const rows = await db
        .select({ slug: projects.slug })
        .from(projects)
        .where(eq(projects.id, stack.projectId))
        .limit(1);
      if (rows[0]) href = `/projects/${rows[0].slug}/deployments`;
    }
    await notify(
      db,
      status === "success" ? "deployment.success" : "deployment.failed",
      status === "success" ? `Deployed ${stackName}` : `Deployment of ${stackName} failed`,
      { body: info?.message ?? null, target: stackName, href },
    );
  } catch (err) {
    console.error("deployment notification failed", err);
  }
}

/**
 * Domains go `pending` while their publish redeploy runs; flip them here.
 * On success the binding is verified against the live containers so a `down`
 * or a partial publish can't leave a domain showing active.
 */
async function resolvePendingDomains(job: Job, stack: Stack | null, status: DeploymentStatus): Promise<void> {
  try {
    const pending = await job.db
      .select()
      .from(domains)
      .where(and(eq(domains.stackId, job.stackId), eq(domains.status, "pending")));
    if (!pending.length) return;

    if (status !== "success") {
      await job.db
        .update(domains)
        .set({
          status: "error",
          lastError:
            status === "cancelled"
              ? "The redeploy was cancelled before the port was published."
              : "The redeploy failed before the port was published.",
          updatedAt: new Date(),
        })
        .where(and(eq(domains.stackId, job.stackId), eq(domains.status, "pending")));
      return;
    }

    const bound = new Set<string>();
    let dockerError: string | null = null;
    try {
      for (const c of await job.docker.listContainers()) {
        if (workloadKey(c) !== stack?.composeProject) continue;
        for (const p of c.ports ?? []) {
          if (p.publicPort) bound.add(`${p.publicPort}:${p.privatePort}`);
        }
      }
    } catch (err) {
      dockerError = err instanceof Error ? err.message : "Could not reach Docker.";
    }

    for (const d of pending) {
      const ok = d.hostPort !== null && bound.has(`${d.hostPort}:${d.containerPort}`);
      await job.db
        .update(domains)
        .set({
          status: ok ? "active" : "error",
          lastError: ok
            ? null
            : (dockerError ??
              `The redeploy finished but port ${d.hostPort ?? d.containerPort} isn't published.`),
          updatedAt: new Date(),
        })
        .where(eq(domains.id, d.id));
    }
  } catch (err) {
    console.error("pending domain resolution failed", err);
  }
}

async function runJob(job: Job): Promise<void> {
  const log = (text: string, stream: DeployLogLine["stream"] = "system") =>
    writeLogLine(job.logFile, { ts: new Date().toISOString(), stream, text });
  let stack: Stack | null = null;
  try {
    stack = await getStack(job.db, job.stackId);
    await job.db
      .update(deployments)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(deployments.id, job.id));

    const target: ComposeTarget | null = stack.composePath
      ? {
          composeProject: stack.composeProject,
          composePath: stack.composePath,
          // Managed stacks: bind sources must resolve on the daemon host, not
          // inside Home's container — pass the host-side stack dir.
          ...(stack.managed ? { projectDirectory: toHostPath(path.dirname(stack.composePath)) } : {}),
        }
      : null;
    const ctx: DeployContext = {
      deploymentId: job.id,
      stack,
      target,
      runner: job.runner,
      signal: job.controller.signal,
      log,
      runOpts: {
        signal: job.controller.signal,
        onLog: (l) => writeLogLine(job.logFile, { ts: l.ts, stream: l.stream, text: l.text }),
      },
      requireTarget() {
        if (!target) {
          throw new ServiceError(400, "This stack has no compose file, so Home cannot run compose for it.", {
            code: "no_compose_file",
            hint: "Point the stack at its compose file (or recreate it from Home) to deploy it from here.",
          });
        }
        return target;
      },
    };

    log(`Starting deployment of ${stack.name} (compose project ${stack.composeProject})`);
    let summary: string | null = null;
    for (const [i, step] of job.steps.entries()) {
      if (job.controller.signal.aborted) throw new ComposeRunError({ code: "cancelled", message: "Cancelled." });
      log(`==> [${i + 1}/${job.steps.length}] ${step.name}`);
      const out = await step.run(ctx);
      if (typeof out === "string" && out) summary = out;
    }
    log("Deployment finished successfully.");
    await resolvePendingDomains(job, stack, "success");
    await finish(job, "success", { summary: job.metaSummary ?? summary ?? job.actionSummary, error: null });
    void notifyDeployment(job.db, stack, "success");
  } catch (err) {
    if (job.controller.signal.aborted) {
      log("Deployment cancelled.");
      await resolvePendingDomains(job, stack, "cancelled");
      await finish(job, "cancelled", {
        summary: "Cancelled",
        error: serializeDeploymentError({ code: "cancelled", message: "Cancelled before it finished." }),
      });
      return;
    }
    const info = toErrorInfo(err);
    log(`Error: ${info.message}`, "stderr");
    if (info.hint) log(`Hint: ${info.hint}`, "system");
    if (err instanceof ComposeRunError && err.output) {
      for (const line of err.output.split("\n").slice(-20)) if (line.trim()) log(line, "stderr");
    }
    if (!(err instanceof ComposeRunError) && !(err instanceof ServiceError)) console.error("deployment failed", err);
    await resolvePendingDomains(job, stack, "failed");
    await finish(job, "failed", { summary: "Failed", error: serializeDeploymentError(info) }).catch((e) =>
      console.error("deployment status update failed", e),
    );
    void notifyDeployment(job.db, stack, "failed", info);
  }
}

/** Resolve when the deployment reaches a terminal status (in this process). */
export async function waitForDeployment(id: string, deps: EngineDeps = {}): Promise<Deployment> {
  const s = state();
  const job = s.running.get(id) ?? s.queue.find((j) => j.id === id);
  if (job) return job.done;
  const row = await getDeploymentRow(deps.db ?? getDb(), id);
  if (!row) throw new ServiceError(404, "Deployment not found.", { code: "not_found" });
  return row;
}

export function isDeploymentActive(id: string): boolean {
  const s = state();
  return s.running.has(id) || s.queue.some((j) => j.id === id);
}

export async function cancelDeployment(id: string, deps: EngineDeps = {}): Promise<Deployment> {
  const db = deps.db ?? getDb();
  const s = state();
  const queuedIdx = s.queue.findIndex((j) => j.id === id);
  if (queuedIdx !== -1) {
    const [job] = s.queue.splice(queuedIdx, 1);
    writeLogLine(job.logFile, { ts: new Date().toISOString(), stream: "system", text: "Cancelled before it started." });
    return finish(job, "cancelled", {
      summary: "Cancelled",
      error: serializeDeploymentError({ code: "cancelled", message: "Cancelled before it started." }),
    });
  }
  const running = s.running.get(id);
  if (running && running.controller.signal.aborted) {
    const row = await getDeploymentRow(db, id);
    if (row && TERMINAL.includes(row.status)) {
      throw new ServiceError(409, "This deployment already finished.", { code: "already_finished" });
    }
    return running.done;
  }
  if (running) {
    writeLogLine(running.logFile, { ts: new Date().toISOString(), stream: "system", text: "Cancel requested, stopping…" });
    running.controller.abort();
    return running.done;
  }
  const row = await getDeploymentRow(db, id);
  if (!row) throw new ServiceError(404, "Deployment not found.", { code: "not_found" });
  if (!TERMINAL.includes(row.status)) {
    // Row says active but no job in this process (e.g. a stale row): close it.
    await db
      .update(deployments)
      .set({
        status: "cancelled",
        finishedAt: new Date(),
        error: serializeDeploymentError({ code: "cancelled", message: "Cancelled." }),
      })
      .where(eq(deployments.id, id));
    return (await getDeploymentRow(db, id))!;
  }
  throw new ServiceError(409, "This deployment already finished.", { code: "already_finished" });
}

export interface DeploymentLogChunk {
  lines: DeployLogLine[];
  nextOffset: number;
  done: boolean;
}

/** Incremental tail: returns complete lines from byte `offset`. */
export async function readDeploymentLog(
  id: string,
  opts: { offset?: number } = {},
  deps: EngineDeps = {},
): Promise<DeploymentLogChunk> {
  const db = deps.db ?? getDb();
  const row = await getDeploymentRow(db, id);
  if (!row) throw new ServiceError(404, "Deployment not found.", { code: "not_found" });
  const terminal = TERMINAL.includes(row.status);
  const file = row.logPath ?? path.join(deploymentsDir(deps.dataDir), `${id}.log`);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  let size = 0;
  try {
    size = fs.statSync(/*turbopackIgnore: true*/ file).size;
  } catch {
    return { lines: [], nextOffset: offset, done: terminal };
  }
  if (offset >= size) return { lines: [], nextOffset: offset, done: terminal };
  const len = Math.min(size - offset, MAX_LOG_READ_BYTES);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(/*turbopackIgnore: true*/ file, "r");
  try {
    fs.readSync(fd, buf, 0, len, offset);
  } finally {
    fs.closeSync(fd);
  }
  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl === -1) {
    // A single line longer than the read window: return it whole-ish.
    return { lines: [parseLogLine(buf.toString("utf8"))], nextOffset: offset + len, done: terminal && offset + len >= size };
  }
  const text = buf.subarray(0, lastNl).toString("utf8");
  const nextOffset = offset + lastNl + 1;
  return {
    lines: text.split("\n").map(parseLogLine),
    nextOffset,
    done: terminal && nextOffset >= size,
  };
}

/**
 * Startup recovery: rows left queued/running by a previous process can never
 * finish, so mark them failed with a clear next step.
 */
export async function recoverInterruptedDeployments(db: Db = getDb()): Promise<number> {
  const s = state();
  const leftovers = await db
    .select()
    .from(deployments)
    .where(inArray(deployments.status, ["queued", "running"]));
  let n = 0;
  for (const row of leftovers) {
    if (s.running.has(row.id) || s.queue.some((j) => j.id === row.id)) continue;
    await db
      .update(deployments)
      .set({
        status: "failed",
        finishedAt: new Date(),
        summary: "Interrupted",
        error: serializeDeploymentError({ code: "interrupted", message: INTERRUPTED_MESSAGE }),
      })
      .where(and(eq(deployments.id, row.id), inArray(deployments.status, ["queued", "running"])));
    if (row.logPath) writeLogLine(row.logPath, { ts: new Date().toISOString(), stream: "system", text: INTERRUPTED_MESSAGE });
    n++;
  }
  return n;
}
