import { randomUUID } from "node:crypto";
import { Cron } from "croner";
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { scheduleRuns, schedules, stacks, type Schedule, type ScheduleKind } from "@/lib/db/schema";
import { enqueueDeployment, waitForDeployment, type DeployAction, type EngineDeps } from "@/lib/deploy/engine";
import { ServiceError } from "@/lib/errors";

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
    const action = DEPLOY_KINDS[s.kind];
    if (!action) {
      throw new ServiceError(501, `${s.kind} schedules are not implemented yet.`, { code: "not_implemented" });
    }
    const ids = await targetStackIds(db, s);
    if (ids.length === 0) throw new ServiceError(400, "This schedule has no stack to act on.", { code: "no_target" });
    const lines: string[] = [];
    for (const stackId of ids) {
      const d = await enqueueDeployment({ stackId, trigger: "schedule", action }, deps);
      const done = await waitForDeployment(d.id, deps);
      lines.push(`${stackId}: ${done.status} (deployment ${done.id})`);
      if (done.status !== "success") status = "failed";
    }
    output = lines.join("\n");
    if (status === "failed") error = "One or more deployments did not succeed. Open the deployment log for details.";
  } catch (err) {
    status = "failed";
    error = err instanceof Error ? err.message : String(err);
  }
  const finishedAt = deps.now?.() ?? new Date();
  await db.update(scheduleRuns).set({ status, finishedAt, output, error }).where(eq(scheduleRuns.id, runId));
  await db.update(schedules).set({ lastRunAt: startedAt, lastStatus: status }).where(eq(schedules.id, s.id));
  return { runId, status };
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
