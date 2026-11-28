import { randomUUID } from "node:crypto";
import { Cron } from "croner";
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { parseBackupError, pruneBackups, runBackup } from "@/lib/backups/engine";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { projectContainers, projects, scheduleRuns, schedules, stacks, type Schedule, type ScheduleKind } from "@/lib/db/schema";
import { DEBLOAT_CATEGORIES, planDebloat } from "@/lib/debloat/plan";
import { executeCleanup } from "@/lib/debloat/execute";
import { enqueueDeployment, waitForDeployment, type DeployAction, type EngineDeps } from "@/lib/deploy/engine";
import { getDocker, type DockerClient } from "@/lib/docker";
import type { ContainerSummary } from "@/lib/docker/types";
import { workloadKey } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { formatBytes } from "@/lib/format";
import { notify } from "@/lib/notifications/service";
import {
  parseScheduleConfig,
  type BackupScheduleConfig,
  type CleanupScheduleConfig,
  type CommandScheduleConfig,
} from "@/lib/schedules/config";

/**
 * In-process scheduler. A tick (every 30s) runs schedules whose persisted
 * next_run_at is due, then recomputes next_run_at with croner. Persisting the
 * next run means restarts neither lose nor double-fire runs.
 */

export const TICK_MS = 30_000;
const DEPLOY_KINDS: Partial<Record<ScheduleKind, DeployAction>> = {
  restart: "restart",
  redeploy: "redeploy",
  pull: "pull",
};

export function validateCron(cron: string, timezone?: string | null): void {
  try {
    new Cron(cron, { paused: true, ...(timezone ? { timezone } : {}) });
  } catch (err) {
    throw new ServiceError(400, `Invalid schedule: ${err instanceof Error ? err.message : String(err)}`, {
      code: "invalid_cron",
      field: "cron",
      hint: "Use five fields: minute hour day-of-month month day-of-week, e.g. 0 4 * * * for daily at 04:00.",
    });
  }
}

/** Next run strictly after `from`, or null when the pattern never fires again. */
export function computeNextRun(cron: string, timezone?: string | null, from: Date = new Date()): Date | null {
  validateCron(cron, timezone);
  const job = new Cron(cron, { paused: true, ...(timezone ? { timezone } : {}) });
  return job.nextRun(from) ?? null;
}

export interface SchedulerDeps extends EngineDeps {
  db?: Db;
  now?: () => Date;
  /** Container access for command/cleanup/backup kinds; defaults to getDocker(). */
  docker?: DockerClient;
  /** Passed through to the backup engine for schedule-triggered backups. */
  backupDir?: string;
}

const g = globalThis as unknown as {
  __homeScheduler?: { timer: ReturnType<typeof setInterval> };
  /** Schedule ids with a run in flight (prevents overlapping runs). */
  __homeSchedulerRunning?: Set<string>;
};

function runningSet(): Set<string> {
  g.__homeSchedulerRunning ??= new Set();
  return g.__homeSchedulerRunning;
}

/** Fill next_run_at for enabled schedules that have none (new rows, or after a pattern change). */
export async function refreshNextRuns(deps: SchedulerDeps = {}): Promise<number> {
  const db = deps.db ?? getDb();
  const now = deps.now?.() ?? new Date();
  const rows = await db
    .select()
    .from(schedules)
    .where(and(eq(schedules.enabled, true), isNull(schedules.nextRunAt)));
  for (const s of rows) {
    let next: Date | null = null;
    try {
      next = computeNextRun(s.cron, s.timezone, now);
    } catch {
      await db.update(schedules).set({ lastStatus: "invalid" }).where(eq(schedules.id, s.id));
      continue;
    }
    await db.update(schedules).set({ nextRunAt: next }).where(eq(schedules.id, s.id));
  }
  return rows.length;
}

async function targetStackIds(db: Db, s: Schedule): Promise<string[]> {
  if (s.stackId) return [s.stackId];
  if (s.projectId) {
    const rows = await db.select({ id: stacks.id }).from(stacks).where(eq(stacks.projectId, s.projectId)).orderBy(asc(stacks.createdAt));
    return rows.map((r) => r.id);
  }
  return [];
}

interface KindRunResult {
  ok: boolean;
  output: string;
  error: string | null;
}

/** Deploy kinds: one deployment per target stack, through the engine queue. */
async function runDeploySchedule(s: Schedule, db: Db, deps: SchedulerDeps): Promise<KindRunResult> {
  const action = DEPLOY_KINDS[s.kind]!;
  const ids = await targetStackIds(db, s);
  if (ids.length === 0) throw new ServiceError(400, "This schedule has no stack to act on.", { code: "no_target" });
  const lines: string[] = [];
  let ok = true;
  for (const stackId of ids) {
    const d = await enqueueDeployment({ stackId, trigger: "schedule", action }, deps);
    const done = await waitForDeployment(d.id, deps);
    lines.push(`${stackId}: ${done.status} (deployment ${done.id})`);
    if (done.status !== "success") ok = false;
  }
  return {
    ok,
    output: lines.join("\n"),
    error: ok ? null : "One or more deployments did not succeed. Open the deployment log for details.",
  };
}

/**
 * Backup kind: run the backup engine per target stack, then apply retention
 * (config.keepLastN) on stacks whose backup succeeded.
 */
async function runBackupSchedule(s: Schedule, db: Db, deps: SchedulerDeps): Promise<KindRunResult> {
  const cfg = parseScheduleConfig("backup", s.config) as BackupScheduleConfig;
  const ids = await targetStackIds(db, s);
  if (ids.length === 0) throw new ServiceError(400, "This schedule has no stack to act on.", { code: "no_target" });
  const docker = deps.docker ?? getDocker();
  const engineDeps = { db, docker, dataDir: deps.dataDir, backupDir: deps.backupDir, now: deps.now };
  const lines: string[] = [];
  let ok = true;
  for (const stackId of ids) {
    const [stack] = await db.select().from(stacks).where(eq(stacks.id, stackId)).limit(1);
    const [project] = stack ? await db.select().from(projects).where(eq(projects.id, stack.projectId)).limit(1) : [];
    if (!stack || !project) {
      ok = false;
      lines.push(`${stackId}: the stack (or its project) was deleted`);
      continue;
    }
    try {
      const done = await runBackup(
        {
          stack,
          project,
          volumes: cfg.volumes,
          includeFiles: cfg.includeFiles,
          stopContainers: cfg.stopContainers,
          trigger: "schedule",
        },
        engineDeps,
      );
      if (done.status !== "success") {
        ok = false;
        lines.push(`${stack.name}: failed — ${parseBackupError(done.error)?.message ?? "unknown error"}`);
        continue;
      }
      lines.push(`${stack.name}: ${done.path ?? "archived"} (${formatBytes(done.bytes ?? 0)})`);
      if (cfg.keepLastN) {
        const pruned = await pruneBackups(stackId, cfg.keepLastN, engineDeps);
        if (pruned > 0) lines.push(`${stack.name}: removed ${pruned} old ${pruned === 1 ? "backup" : "backups"}`);
      }
    } catch (err) {
      ok = false;
      lines.push(`${stack.name}: failed — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { ok, output: lines.join("\n"), error: ok ? null : "One or more backups did not succeed." };
}

/** Containers the schedule may act on: the stack's compose project, or the whole project's. */
async function scopedContainers(db: Db, s: Schedule, docker: DockerClient): Promise<ContainerSummary[]> {
  const all = await docker.listContainers();
  if (s.stackId) {
    const [st] = await db.select({ cp: stacks.composeProject }).from(stacks).where(eq(stacks.id, s.stackId)).limit(1);
    return st ? all.filter((c) => workloadKey(c) === st.cp) : [];
  }
  if (s.projectId) {
    const cps = new Set(
      (await db.select({ cp: stacks.composeProject }).from(stacks).where(eq(stacks.projectId, s.projectId))).map((r) => r.cp),
    );
    const manual = new Set(
      (await db.select({ name: projectContainers.containerName }).from(projectContainers).where(eq(projectContainers.projectId, s.projectId))).map((r) => r.name),
    );
    return all.filter((c) => {
      const key = workloadKey(c);
      return key ? cps.has(key) : manual.has(c.name);
    });
  }
  return [];
}

/** Command kind: `sh -lc <command>` inside one project container (matched by name). */
async function runCommandSchedule(s: Schedule, db: Db, deps: SchedulerDeps): Promise<KindRunResult> {
  const cfg = parseScheduleConfig("command", s.config) as CommandScheduleConfig;
  const docker = deps.docker ?? getDocker();
  const scope = await scopedContainers(db, s, docker);
  const match = scope.find((c) => c.name === cfg.containerName);
  if (!match) {
    throw new ServiceError(400, `No container named "${cfg.containerName}" belongs to this ${s.stackId ? "stack" : "project"}.`, {
      code: "container_not_found",
      hint: "Container names change when a stack is renamed. Edit the schedule and pick the container again.",
    });
  }
  const res = await docker.execInContainer(match.id, ["sh", "-lc", cfg.command], { timeoutMs: cfg.timeoutSec * 1000 });
  const output = res.output.slice(-64 * 1024).trim();
  if (res.exitCode !== 0) {
    return { ok: false, output: output || "(no output)", error: `Command exited with code ${res.exitCode} in ${match.name}.` };
  }
  return { ok: true, output: output || "Command finished with no output.", error: null };
}

/** Cleanup kind: plan + execute the configured categories, audit, report reclaimed bytes. */
async function runCleanupSchedule(s: Schedule, db: Db, deps: SchedulerDeps): Promise<KindRunResult> {
  const cfg = parseScheduleConfig("cleanup", s.config) as CleanupScheduleConfig;
  const docker = deps.docker ?? getDocker();
  const plan = planDebloat(await docker.diskUsage());
  const wanted = new Set(cfg.categories);
  const items = DEBLOAT_CATEGORIES.filter((c) => wanted.has(c)).flatMap((c) => plan.categories[c].items);
  if (items.length === 0) return { ok: true, output: "Nothing to clean up.", error: null };
  const result = await executeCleanup(docker, items);
  await writeAudit(
    {
      userId: null,
      action: "debloat.cleanup",
      target: "docker",
      details: {
        source: "schedule",
        scheduleId: s.id,
        requested: Object.fromEntries(cfg.categories.map((c) => [c, plan.categories[c].items.length])),
        removed: result.results
          .filter((r) => r.ok)
          .map(({ item }) => ({ category: item.category, id: item.id, label: item.label, bytes: item.bytes })),
        failed: result.results
          .filter((r) => !r.ok)
          .map(({ item, error }) => ({ category: item.category, id: item.id, label: item.label, error: error ?? "Unknown error" })),
      },
      bytesReclaimed: result.reclaimedBytes,
    },
    db,
  );
  const output = `Reclaimed ${formatBytes(result.reclaimedBytes)}`;
  if (result.failed > 0) {
    return { ok: false, output, error: `${result.failed} item(s) could not be removed. See the debloat history.` };
  }
  return { ok: true, output, error: null };
}

/** Execute one schedule now. Resolves when the run row is final. */
export async function runSchedule(
  s: Schedule,
  deps: SchedulerDeps = {},
  opts: { runId?: string } = {},
): Promise<{ runId: string; status: "success" | "failed" }> {
  const db = deps.db ?? getDb();
  const runId = opts.runId ?? randomUUID();
  const startedAt = deps.now?.() ?? new Date();
  await db.insert(scheduleRuns).values({ id: runId, scheduleId: s.id, status: "running", startedAt });

  let status: "success" | "failed" = "success";
  let output = "";
  let error: string | null = null;
  try {
    let result: KindRunResult;
    if (DEPLOY_KINDS[s.kind]) result = await runDeploySchedule(s, db, deps);
    else if (s.kind === "backup") result = await runBackupSchedule(s, db, deps);
    else if (s.kind === "command") result = await runCommandSchedule(s, db, deps);
    else if (s.kind === "cleanup") result = await runCleanupSchedule(s, db, deps);
    else throw new ServiceError(501, `${s.kind} schedules are not implemented yet.`, { code: "not_implemented" });
    if (!result.ok) status = "failed";
    output = result.output;
    error = result.error;
  } catch (err) {
    status = "failed";
    error = err instanceof Error ? err.message : String(err);
  }
  const finishedAt = deps.now?.() ?? new Date();
  await db.update(scheduleRuns).set({ status, finishedAt, output, error }).where(eq(scheduleRuns.id, runId));
  await db.update(schedules).set({ lastRunAt: startedAt, lastStatus: status }).where(eq(schedules.id, s.id));
  if (status === "failed") void notifyScheduleFailed(db, s, error);
  return { runId, status };
}

/** Fire-and-forget event on a failed run. Never lets a dead channel break the scheduler. */
async function notifyScheduleFailed(db: Db, s: Schedule, error: string | null): Promise<void> {
  try {
    let slug: string | null = null;
    let projectId = s.projectId;
    if (!projectId && s.stackId) {
      const st = await db.select({ projectId: stacks.projectId }).from(stacks).where(eq(stacks.id, s.stackId)).limit(1);
      projectId = st[0]?.projectId ?? null;
    }
    if (projectId) {
      const p = await db.select({ slug: projects.slug }).from(projects).where(eq(projects.id, projectId)).limit(1);
      slug = p[0]?.slug ?? null;
    }
    await notify(db, "schedule.failed", `Schedule "${s.name}" failed`, {
      body: error,
      target: s.name,
      href: slug ? `/projects/${slug}/schedules` : null,
    });
  } catch (err) {
    console.error("schedule notification failed", err);
  }
}

/**
 * Run every enabled schedule whose next_run_at is due. next_run_at is advanced
 * before the run starts so a slow run cannot fire twice.
 */
export async function runDueSchedules(deps: SchedulerDeps = {}): Promise<{ runId: string; status: "success" | "failed" }[]> {
  const db = deps.db ?? getDb();
  const now = deps.now?.() ?? new Date();
  await refreshNextRuns({ ...deps, db });
  const due = await db
    .select()
    .from(schedules)
    .where(and(eq(schedules.enabled, true), lte(schedules.nextRunAt, now)));
  const running = runningSet();
  const runs: Promise<{ runId: string; status: "success" | "failed" }>[] = [];
  for (const s of due) {
    if (running.has(s.id)) continue;
    let next: Date | null = null;
    try {
      next = computeNextRun(s.cron, s.timezone, now);
    } catch {
      /* invalid pattern: stop scheduling it */
    }
    await db.update(schedules).set({ nextRunAt: next }).where(eq(schedules.id, s.id));
    running.add(s.id);
    runs.push(runSchedule(s, { ...deps, db }).finally(() => running.delete(s.id)));
  }
  return Promise.all(runs);
}

/** True while a run of this schedule is in flight (tick or "Run now"). */
export function isScheduleRunning(id: string): boolean {
  return runningSet().has(id);
}

/**
 * "Run now": same dispatch as the tick (runSchedule) and the same overlap
 * guard. Returns immediately with the run id; `done` settles when the run row
 * is final. Returns null when a run of this schedule is already in flight.
 * Does not touch next_run_at.
 */
export function startScheduleRun(
  s: Schedule,
  deps: SchedulerDeps = {},
): { runId: string; done: Promise<{ runId: string; status: "success" | "failed" }> } | null {
  const running = runningSet();
  if (running.has(s.id)) return null;
  running.add(s.id);
  const runId = randomUUID();
  const done = runSchedule(s, deps, { runId }).finally(() => running.delete(s.id));
  // Callers may not await `done`; never leave an unhandled rejection behind.
  done.catch((err) => console.error("schedule run failed", err));
  return { runId, done };
}

/**
 * Call after schedules are created, edited, toggled or deleted: disabled rows
 * lose next_run_at, enabled rows without one get it filled. Services set
 * next_run_at themselves on save; this keeps the table consistent for the tick
 * loop, which reads next_run_at on every tick (so changes apply within TICK_MS).
 */
export async function rescheduleAll(deps: SchedulerDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  await db.update(schedules).set({ nextRunAt: null }).where(eq(schedules.enabled, false));
  await refreshNextRuns({ ...deps, db });
}

export function isSchedulerRunning(): boolean {
  return !!g.__homeScheduler;
}

/** Start the tick loop (idempotent). Called from instrumentation in the Node runtime. */
export function startScheduler(deps: SchedulerDeps & { tickMs?: number } = {}): void {
  if (g.__homeScheduler) return;
  const tick = () => {
    runDueSchedules(deps).catch((err) => console.error("scheduler tick failed", err));
  };
  const timer = setInterval(tick, deps.tickMs ?? TICK_MS);
  timer.unref?.();
  g.__homeScheduler = { timer };
  tick();
}

export function stopScheduler(): void {
  if (!g.__homeScheduler) return;
  clearInterval(g.__homeScheduler.timer);
  g.__homeScheduler = undefined;
}
