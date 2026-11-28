import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetBackupEngineForTests } from "@/lib/backups/engine";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { auditLog, projects, scheduleRuns, schedules } from "@/lib/db/schema";
import { resetDeployEngineForTests } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { ServiceError } from "@/lib/errors";
import { rescheduleAll, startScheduleRun } from "@/lib/scheduler";
import {
  createSchedule,
  createScheduleSchema,
  deleteSchedule,
  isValidTimeZone,
  listProjectSchedules,
  listScheduleRuns,
  runScheduleNow,
  updateSchedule,
  updateScheduleSchema,
} from "@/lib/schedules/service";
import { createStack } from "@/lib/stacks/service";

describe("schedule input schemas", () => {
  it("accepts supported kinds with defaults and rejects unknown ones", () => {
    const ok = createScheduleSchema.parse({ name: " Nightly ", kind: "restart", cron: "0 4 * * *" });
    expect(ok).toEqual({ name: "Nightly", kind: "restart", stackId: null, cron: "0 4 * * *", timezone: null, enabled: true });
    expect(createScheduleSchema.safeParse({ name: "B", kind: "backup", cron: "0 4 * * *" }).success).toBe(true);
    expect(createScheduleSchema.safeParse({ name: "B", kind: "bogus", cron: "0 4 * * *" }).success).toBe(false);
    expect(createScheduleSchema.safeParse({ name: "", kind: "pull", cron: "0 4 * * *" }).success).toBe(false);
    const badTz = createScheduleSchema.safeParse({ name: "x", kind: "pull", cron: "0 4 * * *", timezone: "Mars/Olympus" });
    expect(badTz.success).toBe(false);
    expect(updateScheduleSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(isValidTimeZone("Europe/Berlin")).toBe(true);
    expect(isValidTimeZone("Nope/Nowhere")).toBe(false);
  });
});

describe("schedules service", () => {
  let db: Db;
  let dir: string;
  let deps: { db: Db; runner: MockComposeRunner; dataDir: string; userId: string; docker: MockDockerClient };
  let stackId: string;
  let otherStackId: string;

  beforeEach(async () => {
    resetDeployEngineForTests();
    resetBackupEngineForTests();
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-schedules-"));
    const docker = createMockDocker({ dataDir: dir });
    const runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
    deps = { db, runner, dataDir: dir, userId: "u1", docker };
    const now = new Date();
    await db.insert(projects).values([
      { id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now },
      { id: "q", name: "Q", slug: "q", kind: "folder", createdAt: now, updatedAt: now },
    ]);
    stackId = (await createStack("p", { source: "inline", compose: "services:\n  a:\n    image: nginx\n" }, { db, dataDir: dir, docker })).id;
    otherStackId = (await createStack("q", { source: "inline", compose: "services:\n  b:\n    image: redis\n" }, { db, dataDir: dir, docker })).id;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates with next_run_at in the schedule's timezone and writes an audit row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T10:07:00Z"));
    const s = await createSchedule("p", { name: "Nightly", kind: "restart", stackId, cron: "0 4 * * *", timezone: "Europe/Berlin", enabled: true }, deps);
    expect(s).toMatchObject({ projectId: "p", stackId, stackName: "main", kind: "restart", enabled: true, running: false, lastStatus: null });
    expect(s.nextRunAt).toBe("2026-03-11T03:00:00.000Z");

    const disabled = await createSchedule("p", { name: "Off", kind: "pull", stackId: null, cron: "*/5 * * * *", timezone: null, enabled: false }, deps);
    expect(disabled.nextRunAt).toBeNull();
    expect(disabled.stackName).toBeNull();

    const list = await listProjectSchedules("p", deps);
    expect(list.map((x) => x.name).sort()).toEqual(["Nightly", "Off"]);
    expect(await listProjectSchedules("q", deps)).toEqual([]);

    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "schedule.create"));
    expect(audits).toHaveLength(2);
    expect(audits[0].userId).toBe("u1");
  });

  it("rejects invalid cron, never-firing patterns and stacks of other projects", async () => {
    const base = { name: "X", kind: "pull" as const, stackId: null, timezone: null, enabled: true };
    await expect(createSchedule("p", { ...base, cron: "not a cron" }, deps)).rejects.toMatchObject({ status: 400, code: "invalid_cron", field: "cron" });
    await expect(createSchedule("p", { ...base, cron: "0 0 30 2 *" }, deps)).rejects.toMatchObject({ status: 400, code: "invalid_cron" });
    await expect(createSchedule("p", { ...base, stackId: otherStackId, cron: "0 4 * * *" }, deps)).rejects.toMatchObject({ status: 400, field: "stackId" });
    await expect(createSchedule("missing", { ...base, cron: "0 4 * * *" }, deps)).rejects.toBeInstanceOf(ServiceError);
    expect(await db.select().from(schedules)).toHaveLength(0);
  });

  it("updates recompute next_run_at; disabling clears it; delete removes runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T10:07:00Z"));
    const s = await createSchedule("p", { name: "Pull", kind: "pull", stackId, cron: "0 4 * * *", timezone: "UTC", enabled: true }, deps);
    expect(s.nextRunAt).toBe("2026-03-11T04:00:00.000Z");

    const moved = await updateSchedule(s.id, { cron: "30 12 * * *" }, deps);
    expect(moved.nextRunAt).toBe("2026-03-10T12:30:00.000Z");

    const renamed = await updateSchedule(s.id, { name: "Pull images", stackId: null }, deps);
    expect(renamed).toMatchObject({ name: "Pull images", stackId: null, nextRunAt: "2026-03-10T12:30:00.000Z" });

    const off = await updateSchedule(s.id, { enabled: false }, deps);
    expect(off.nextRunAt).toBeNull();
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "schedule.disable"));
    expect(audit).toBeDefined();

    const on = await updateSchedule(s.id, { enabled: true }, deps);
    expect(on.nextRunAt).toBe("2026-03-10T12:30:00.000Z");

    await expect(updateSchedule(s.id, { stackId: otherStackId }, deps)).rejects.toMatchObject({ field: "stackId" });
    await expect(updateSchedule("nope", { enabled: true }, deps)).rejects.toMatchObject({ status: 404 });

    await db.insert(scheduleRuns).values({ id: "r1", scheduleId: s.id, status: "success", startedAt: new Date(), finishedAt: new Date() });
    await deleteSchedule(s.id, deps);
    expect(await db.select().from(schedules)).toHaveLength(0);
    expect(await db.select().from(scheduleRuns)).toHaveLength(0);
  });

  it("rescheduleAll clears disabled rows and fills missing next runs", async () => {
    const created = new Date();
    await db.insert(schedules).values([
      { id: "a", projectId: "p", kind: "pull", name: "A", cron: "*/10 * * * *", enabled: true, createdAt: created },
      { id: "b", projectId: "p", kind: "pull", name: "B", cron: "*/10 * * * *", enabled: false, nextRunAt: new Date(), createdAt: created },
    ]);
    await rescheduleAll(deps);
    const rows = await db.select().from(schedules);
    expect(rows.find((r) => r.id === "a")!.nextRunAt).not.toBeNull();
    expect(rows.find((r) => r.id === "b")!.nextRunAt).toBeNull();
  });

  it("run now dispatches through the deploy engine and records the run", async () => {
    const s = await createSchedule("p", { name: "Restart", kind: "restart", stackId, cron: "0 4 * * *", timezone: null, enabled: true }, deps);
    const before = (await db.select().from(schedules).where(eq(schedules.id, s.id)))[0].nextRunAt;

    const { run, schedule } = await runScheduleNow(s.id, { ...deps, waitMs: 5_000 });
    expect(run).toMatchObject({ scheduleId: s.id, status: "success", error: null });
    expect(run.durationMs).not.toBeNull();
    expect(run.output).toMatch(/success/);
    expect(schedule.lastStatus).toBe("success");
    // Manual runs don't move the timed schedule.
    expect(schedule.nextRunAt).toBe(before!.toISOString());

    const runs = await listScheduleRuns(s.id, {}, deps);
    expect(runs.map((r) => r.id)).toEqual([run.id]);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "schedule.run"));
    expect(audit.target).toBe("Restart");
  });

  it("returns a running run when the dispatch is slow and refuses overlapping runs", async () => {
    const s = await createSchedule("p", { name: "Slow", kind: "redeploy", stackId, cron: "0 4 * * *", timezone: null, enabled: true }, deps);
    const slowDeps = { ...deps, runner: new MockComposeRunner({ docker: createMockDocker({ dataDir: dir }), stepDelayMs: 30 }) };
    const { run } = await runScheduleNow(s.id, { ...slowDeps, waitMs: 0 });
    expect(run.status).toBe("running");
    const [row] = await db.select().from(schedules).where(eq(schedules.id, s.id));
    expect(startScheduleRun(row, slowDeps)).toBeNull();
    await expect(runScheduleNow(s.id, slowDeps)).rejects.toMatchObject({ status: 409, code: "schedule_running" });
    await vi.waitFor(async () => {
      const [r] = await db.select().from(scheduleRuns).where(eq(scheduleRuns.id, run.id));
      expect(r.status).not.toBe("running");
    }, { timeout: 10_000 });
  });

  it("backup schedules dispatch to the backup engine", async () => {
    await db.insert(schedules).values({ id: "bk", projectId: "p", kind: "backup", name: "Backup", cron: "0 4 * * *", enabled: true, createdAt: new Date() });
    const { run } = await runScheduleNow("bk", { ...deps, waitMs: 2_000 });
    expect(run.status).toBe("success");
    expect(run.output).toMatch(/main: p\/main\/\d{8}-\d{6}-[0-9a-f]{6}\.tar\.gz \(/);
  });
});
