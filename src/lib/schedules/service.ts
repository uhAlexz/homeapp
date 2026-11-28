import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { scheduleRuns, schedules, stacks, type Schedule, type ScheduleRun } from "@/lib/db/schema";
import { ServiceError } from "@/lib/errors";
import {
  computeNextRun,
  isScheduleRunning,
  rescheduleAll,
  startScheduleRun,
  validateCron,
  type SchedulerDeps,
} from "@/lib/scheduler";
import { resolveProject } from "@/lib/stacks/service";
import { parseScheduleConfig } from "./config";
import { SUPPORTED_SCHEDULE_KINDS, type ScheduleConfig, type ScheduleRunView, type ScheduleView } from "./types";

/**
 * Schedules CRUD for the project page. next_run_at is computed on every save
 * (croner, in the schedule's timezone) so the scheduler tick picks changes up
 * without a restart; `rescheduleAll()` keeps disabled rows cleared.
 */

export interface ScheduleDeps extends SchedulerDeps {
  userId?: string | null;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const nameSchema = z.string().trim().min(1, "Name is required.").max(80, "Use 80 characters or fewer.");
const cronSchema = z.string().trim().min(1, "Choose when the schedule runs.").max(120);
const tzSchema = z
  .string()
  .trim()
  .max(64)
  .refine((tz) => tz === "" || isValidTimeZone(tz), "Unknown time zone. Pick one from the list.")
  .nullable();

const configSchema = z.record(z.string(), z.unknown()).nullish();

export const createScheduleSchema = z.object({
  name: nameSchema,
  kind: z.enum(SUPPORTED_SCHEDULE_KINDS, {
    error: "This kind of schedule isn't available.",
  }),
  /** null = every stack of the project. */
  stackId: z.string().trim().min(1).max(100).nullable().default(null),
  cron: cronSchema,
  timezone: tzSchema.default(null),
  enabled: z.boolean().default(true),
  /** Kind-specific options (backup/command/cleanup); validated per kind. */
  config: configSchema,
});

export const updateScheduleSchema = z
  .object({
    name: nameSchema,
    kind: createScheduleSchema.shape.kind,
    stackId: z.string().trim().min(1).max(100).nullable(),
    cron: cronSchema,
    timezone: tzSchema,
    enabled: z.boolean(),
    config: configSchema,
  })
  .partial();

export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export function toScheduleView(s: Schedule, stackName: string | null): ScheduleView {
  return {
    id: s.id,
    projectId: s.projectId,
    stackId: s.stackId,
    stackName,
    kind: s.kind,
    name: s.name,
    cron: s.cron,
    timezone: s.timezone,
    enabled: s.enabled,
    config: (s.config as ScheduleConfig | null) ?? null,
    nextRunAt: s.nextRunAt ? s.nextRunAt.toISOString() : null,
    lastRunAt: s.lastRunAt ? s.lastRunAt.toISOString() : null,
    lastStatus: s.lastStatus,
    createdAt: s.createdAt.toISOString(),
    running: isScheduleRunning(s.id),
  };
}

export function toScheduleRunView(r: ScheduleRun): ScheduleRunView {
  return {
    id: r.id,
    scheduleId: r.scheduleId,
    status: r.status,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
    durationMs: r.finishedAt ? Math.max(0, r.finishedAt.getTime() - r.startedAt.getTime()) : null,
    output: r.output,
    error: r.error,
  };
}

async function stackNames(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map();
  const rows = await db.select({ id: stacks.id, name: stacks.name }).from(stacks).where(inArray(stacks.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function viewOf(db: Db, s: Schedule): Promise<ScheduleView> {
  const names = await stackNames(db, [s.stackId]);
  return toScheduleView(s, s.stackId ? (names.get(s.stackId) ?? null) : null);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export async function getScheduleOr404(id: string, db: Db = getDb()): Promise<Schedule> {
  const rows = await db.select().from(schedules).where(eq(schedules.id, id)).limit(1);
  if (!rows[0]) throw new ServiceError(404, "Schedule not found.", { code: "not_found", hint: "It may have been deleted. Reload the page." });
  return rows[0];
}

async function assertStackInProject(db: Db, projectId: string, stackId: string | null): Promise<void> {
  if (!stackId) return;
  const rows = await db
    .select({ id: stacks.id })
    .from(stacks)
    .where(and(eq(stacks.id, stackId), eq(stacks.projectId, projectId)))
    .limit(1);
  if (rows.length === 0) {
    throw new ServiceError(400, "That stack doesn't belong to this project.", {
      code: "invalid_stack",
      field: "stackId",
      hint: "Pick one of the project's stacks, or All stacks.",
    });
  }
}

/** Validates the pattern + zone and returns the next run (null when disabled). */
export function nextRunFor(cron: string, timezone: string | null, enabled: boolean, now: Date = new Date()): Date | null {
  validateCron(cron, timezone);
  const next = computeNextRun(cron, timezone, now);
  if (!next) {
    throw new ServiceError(400, "This schedule never runs.", {
      code: "invalid_cron",
      field: "cron",
      hint: "The pattern has no future date (for example February 30). Pick another day.",
    });
  }
  return enabled ? next : null;
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

/** Schedules of a project: rows with project_id, plus rows that only target one of its stacks. */
export async function listProjectSchedules(projectIdOrSlug: string, deps: ScheduleDeps = {}): Promise<ScheduleView[]> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(projectIdOrSlug, db);
  const stackRows = await db.select({ id: stacks.id, name: stacks.name }).from(stacks).where(eq(stacks.projectId, project.id));
  const stackIds = stackRows.map((s) => s.id);
  const rows = await db
    .select()
    .from(schedules)
    .where(stackIds.length > 0 ? or(eq(schedules.projectId, project.id), inArray(schedules.stackId, stackIds)) : eq(schedules.projectId, project.id))
    .orderBy(desc(schedules.createdAt));
  const names = new Map(stackRows.map((s) => [s.id, s.name]));
  return rows.map((s) => toScheduleView(s, s.stackId ? (names.get(s.stackId) ?? null) : null));
}

export async function createSchedule(projectIdOrSlug: string, input: CreateScheduleInput, deps: ScheduleDeps = {}): Promise<ScheduleView> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(projectIdOrSlug, db);
  await assertStackInProject(db, project.id, input.stackId);
  const timezone = input.timezone || null;
  const now = deps.now?.() ?? new Date();
  const nextRunAt = nextRunFor(input.cron, timezone, input.enabled, now);
  // Validated per kind: command/cleanup require their options; backup fills defaults.
  const config = parseScheduleConfig(input.kind, input.config ?? undefined);
  const row: Schedule = {
    id: randomUUID(),
    projectId: project.id,
    stackId: input.stackId,
    kind: input.kind,
    name: input.name,
    cron: input.cron,
    timezone,
    enabled: input.enabled,
    config,
    nextRunAt,
    lastRunAt: null,
    lastStatus: null,
    createdAt: now,
  };
  await db.insert(schedules).values(row);
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "schedule.create",
      target: `${project.name}/${row.name}`,
      details: { id: row.id, kind: row.kind, stackId: row.stackId, cron: row.cron, timezone, enabled: row.enabled, config },
    },
    db,
  );
  await rescheduleAll({ ...deps, db });
  return viewOf(db, row);
}

export async function updateSchedule(id: string, patch: UpdateScheduleInput, deps: ScheduleDeps = {}): Promise<ScheduleView> {
  const db = deps.db ?? getDb();
  const existing = await getScheduleOr404(id, db);
  const set: Partial<Schedule> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.kind !== undefined) set.kind = patch.kind;
  if (patch.stackId !== undefined) {
    if (existing.projectId) await assertStackInProject(db, existing.projectId, patch.stackId);
    else if (patch.stackId === null) {
      throw new ServiceError(400, "This schedule needs a target stack.", { code: "invalid_stack", field: "stackId" });
    }
    set.stackId = patch.stackId;
  }
  if (patch.cron !== undefined) set.cron = patch.cron;
  if (patch.timezone !== undefined) set.timezone = patch.timezone || null;
  if (patch.enabled !== undefined) set.enabled = patch.enabled;
  if (patch.config !== undefined) {
    // Re-validate against the kind the schedule ends up with.
    const kind = patch.kind ?? existing.kind;
    set.config = parseScheduleConfig(kind, patch.config ?? undefined);
  } else if (patch.kind !== undefined && patch.kind !== existing.kind) {
    // Kind change without options: reset so stale config can't leak across kinds.
    set.config = parseScheduleConfig(patch.kind, undefined);
  }

  const merged: Schedule = { ...existing, ...set };
  const timingChanged = patch.cron !== undefined || patch.timezone !== undefined || patch.enabled !== undefined;
  if (timingChanged) {
    const next = nextRunFor(merged.cron, merged.timezone, merged.enabled, deps.now?.() ?? new Date());
    set.nextRunAt = next;
    merged.nextRunAt = next;
    if (merged.enabled && existing.lastStatus === "invalid") {
      set.lastStatus = null;
      merged.lastStatus = null;
    }
  }
  if (Object.keys(set).length > 0) {
    await db.update(schedules).set(set).where(eq(schedules.id, id));
  }
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: patch.enabled !== undefined && Object.keys(patch).length === 1 ? (patch.enabled ? "schedule.enable" : "schedule.disable") : "schedule.update",
      target: merged.name,
      details: { id, fields: Object.keys(patch) },
    },
    db,
  );
  await rescheduleAll({ ...deps, db });
  return viewOf(db, { ...merged, ...set });
}

export async function deleteSchedule(id: string, deps: ScheduleDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  const existing = await getScheduleOr404(id, db);
  await db.delete(schedules).where(eq(schedules.id, id));
  await writeAudit(
    { userId: deps.userId ?? null, action: "schedule.delete", target: existing.name, details: { id, kind: existing.kind } },
    db,
  );
}

export async function listScheduleRuns(id: string, opts: { limit?: number } = {}, deps: ScheduleDeps = {}): Promise<ScheduleRunView[]> {
  const db = deps.db ?? getDb();
  await getScheduleOr404(id, db);
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const rows = await db
    .select()
    .from(scheduleRuns)
    .where(eq(scheduleRuns.scheduleId, id))
    .orderBy(desc(scheduleRuns.startedAt))
    .limit(limit);
  return rows.map(toScheduleRunView);
}

/**
 * Run a schedule now through the scheduler's dispatch. Waits up to `waitMs`
 * for quick runs to finish so the response can carry the final status;
 * otherwise returns the run while it is still `running` (poll /runs).
 */
export async function runScheduleNow(
  id: string,
  deps: ScheduleDeps & { waitMs?: number } = {},
): Promise<{ run: ScheduleRunView; schedule: ScheduleView }> {
  const db = deps.db ?? getDb();
  const s = await getScheduleOr404(id, db);
  const started = startScheduleRun(s, { ...deps, db });
  if (!started) {
    throw new ServiceError(409, "This schedule is already running.", {
      code: "schedule_running",
      hint: "Wait for the current run to finish, then try again.",
    });
  }
  await writeAudit({ userId: deps.userId ?? null, action: "schedule.run", target: s.name, details: { id, runId: started.runId, kind: s.kind } }, db);
  const waitMs = deps.waitMs ?? 1500;
  await Promise.race([started.done.catch(() => undefined), new Promise((r) => setTimeout(r, waitMs))]);
  const [row] = await db.select().from(scheduleRuns).where(eq(scheduleRuns.id, started.runId)).limit(1);
  const startedAt = new Date().toISOString();
  const run: ScheduleRunView = row
    ? toScheduleRunView(row)
    : { id: started.runId, scheduleId: id, status: "running", startedAt, finishedAt: null, durationMs: null, output: null, error: null };
  return { run, schedule: await viewOf(db, await getScheduleOr404(id, db)) };
}
