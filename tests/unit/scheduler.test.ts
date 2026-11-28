import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetBackupEngineForTests } from "@/lib/backups/engine";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { deployments, projects, scheduleRuns, schedules } from "@/lib/db/schema";
import { resetDeployEngineForTests } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { computeNextRun, refreshNextRuns, runDueSchedules, startScheduler, stopScheduler, validateCron } from "@/lib/scheduler";
import { createStack } from "@/lib/stacks/service";

describe("computeNextRun", () => {
  it("computes the next fire time in UTC and in a timezone", () => {
    const from = new Date("2026-03-10T10:07:00Z");
    expect(computeNextRun("*/15 * * * *", null, from)?.toISOString()).toBe("2026-03-10T10:15:00.000Z");
    expect(computeNextRun("0 4 * * *", "UTC", from)?.toISOString()).toBe("2026-03-11T04:00:00.000Z");
    // 04:00 in Berlin (UTC+1 in March before DST) = 03:00Z
    expect(computeNextRun("0 4 * * *", "Europe/Berlin", from)?.toISOString()).toBe("2026-03-11T03:00:00.000Z");
    expect(() => validateCron("not a cron")).toThrow(/Invalid schedule/);
  });
});

describe("scheduler dispatch", () => {
  let db: Db;
  let dir: string;
  let deps: { db: Db; runner: MockComposeRunner; dataDir: string; now: () => Date; docker: MockDockerClient };
  let stackId: string;

  beforeEach(async () => {
    resetDeployEngineForTests();
    resetBackupEngineForTests();
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-sched-"));
    const docker = createMockDocker({ dataDir: dir });
    const runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
    deps = { db, runner, dataDir: dir, now: () => new Date(), docker };
    const now = new Date();
    await db.insert(projects).values({ id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now });
    const stack = await createStack("p", { source: "inline", compose: "services:\n  a:\n    image: nginx\n" }, { db, dataDir: dir, docker });
    stackId = stack.id;
  });

  afterEach(() => {
    stopScheduler();
    vi.useRealTimers();
  });

  it("fills next_run_at, runs due schedules through the deploy engine and advances", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T10:07:00Z"));
    const created = new Date();
    await db.insert(schedules).values([
      { id: "s-restart", stackId, kind: "restart", name: "Nightly restart", cron: "*/10 * * * *", enabled: true, createdAt: created },
      { id: "s-backup", projectId: "p", kind: "backup", name: "Backup", cron: "*/10 * * * *", enabled: true, createdAt: created },
      { id: "s-off", stackId, kind: "pull", name: "Off", cron: "* * * * *", enabled: false, createdAt: created },
    ]);
    expect(await refreshNextRuns(deps)).toBe(2);
    const [r] = await db.select().from(schedules).where(eq(schedules.id, "s-restart"));
    expect(r.nextRunAt?.toISOString()).toBe("2026-03-10T10:10:00.000Z");

    // Not due yet.
    expect(await runDueSchedules(deps)).toEqual([]);

    vi.setSystemTime(new Date("2026-03-10T10:10:30Z"));
    const runs = await runDueSchedules(deps);
    expect(runs.map((x) => x.status).sort()).toEqual(["success", "success"]);

    const rows = await db.select().from(scheduleRuns);
    const backupRun = rows.find((x) => x.scheduleId === "s-backup")!;
    expect(backupRun.status).toBe("success");
    expect(backupRun.output).toMatch(/main: p\/main\/\d{8}-\d{6}-[0-9a-f]{6}\.tar\.gz \(/);
    const restartRun = rows.find((x) => x.scheduleId === "s-restart")!;
    expect(restartRun.status).toBe("success");
    expect(restartRun.output).toMatch(/success/);

    const deps2 = await db.select().from(deployments);
    expect(deps2).toHaveLength(1);
    expect(deps2[0]).toMatchObject({ trigger: "schedule", status: "success", summary: "Restarted" });

    const [after] = await db.select().from(schedules).where(eq(schedules.id, "s-restart"));
    expect(after.nextRunAt?.toISOString()).toBe("2026-03-10T10:20:00.000Z");
    expect(after.lastStatus).toBe("success");
    expect(after.lastRunAt?.toISOString()).toBe("2026-03-10T10:10:30.000Z");
    const [off] = await db.select().from(schedules).where(eq(schedules.id, "s-off"));
    expect(off.nextRunAt).toBeNull();
  });

  it("the tick loop fires on the interval", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-03-10T10:09:50Z"));
    await db.insert(schedules).values({ id: "s1", stackId, kind: "pull", name: "Pull", cron: "*/10 * * * *", enabled: true, createdAt: new Date() });
    startScheduler({ ...deps, tickMs: 1000 });
    await vi.waitFor(async () => {
      const [s] = await db.select().from(schedules);
      expect(s.nextRunAt).not.toBeNull();
    });
    vi.setSystemTime(new Date("2026-03-10T10:10:01Z"));
    vi.advanceTimersByTime(1000);
    await vi.waitFor(async () => {
      const rows = await db.select().from(scheduleRuns);
      expect(rows.map((x) => x.status)).toEqual(["success"]);
    });
  });
});
