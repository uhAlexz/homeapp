import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { resetBackupEngineForTests } from "@/lib/backups/engine";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { auditLog, backups, projects, scheduleRuns, schedules, type Schedule, type Stack } from "@/lib/db/schema";
import { resetDeployEngineForTests } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { runSchedule } from "@/lib/scheduler";
import { createStack } from "@/lib/stacks/service";

const COMPOSE = "services:\n  app:\n    image: nginx\n    volumes:\n      - data:/data\nvolumes:\n  data:\n";

describe("scheduler dispatch: backup / command / cleanup", () => {
  let db: Db;
  let dir: string;
  let docker: MockDockerClient;
  let stack: Stack;
  let deps: { db: Db; docker: MockDockerClient; runner: MockComposeRunner; dataDir: string };

  beforeEach(async () => {
    resetDeployEngineForTests();
    resetBackupEngineForTests();
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-schedkinds-"));
    docker = createMockDocker({ dataDir: dir });
    const runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
    deps = { db, docker, runner, dataDir: dir };
    const now = new Date();
    await db.insert(projects).values({ id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now });
    stack = await createStack("p", { source: "inline", compose: COMPOSE }, { db, dataDir: dir, docker });
    docker.upsertComposeProject(
      stack.composeProject,
      [{ name: "app", image: "nginx", volumes: [`${stack.composeProject}_data`] }],
      stack.composePath!,
    );
  });

  async function insertSchedule(row: {
    id: string;
    kind: Schedule["kind"];
    projectId?: string | null;
    stackId?: string | null;
    config?: Schedule["config"];
  }): Promise<Schedule> {
    await db.insert(schedules).values({
      id: row.id,
      kind: row.kind,
      projectId: row.projectId ?? null,
      stackId: row.stackId ?? null,
      name: row.id,
      cron: "0 4 * * *",
      enabled: true,
      config: row.config ?? null,
      createdAt: new Date(),
    });
    return (await db.select().from(schedules).where(eq(schedules.id, row.id)).limit(1))[0];
  }

  const runRows = async (id: string) =>
    await db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, id));
  const runRow = async (id: string) => (await runRows(id))[0];

  it("backup: archives the target stack, writes the archive, applies keepLastN", async () => {
    const s = await insertSchedule({
      id: "sb",
      stackId: stack.id,
      kind: "backup",
      config: { volumes: "all", includeFiles: true, stopContainers: false, keepLastN: 1 },
    });
    const first = await runSchedule(s, deps);
    expect(first.status).toBe("success");

    const rows = await db.select().from(backups).where(eq(backups.stackId, stack.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "success", trigger: "schedule" });
    expect(rows[0].path).toMatch(/^p\/main\/\d{8}-\d{6}-[0-9a-f]{6}\.tar\.gz$/);
    expect(existsSync(path.join(dir, "backups", ...rows[0].path!.split("/")))).toBe(true);

    const run = await runRow("sb");
    expect(run.output).toMatch(/main: p\/main\/\d{8}-\d{6}-[0-9a-f]{6}\.tar\.gz/);
    expect((await db.select().from(schedules).where(eq(schedules.id, "sb")))[0].lastStatus).toBe("success");

    // Second run: keepLastN=1 prunes the previous archive.
    const second = await runSchedule(s, deps);
    expect(second.status).toBe("success");
    const after = await db.select().from(backups).where(eq(backups.stackId, stack.id));
    expect(after).toHaveLength(1);
    expect(after[0].id).not.toBe(rows[0].id);
    expect((await runRows("sb")).some((r) => r.output?.includes("removed 1 old backup"))).toBe(true);
  });

  it("backup: fails the run when there is nothing to back up", async () => {
    const empty = await createStack("p", { source: "inline", compose: "services:\n  web:\n    image: nginx\n" }, { db, dataDir: dir, docker });
    const s = await insertSchedule({
      id: "sb2",
      stackId: empty.id,
      kind: "backup",
      config: { volumes: "all", includeFiles: false, stopContainers: false },
    });
    const { status } = await runSchedule(s, deps);
    expect(status).toBe("failed");
    expect((await runRow("sb2")).output).toMatch(/nothing to back up/i);
  });

  it("command: runs in the named container and fails on a nonzero exit", async () => {
    const container = `${stack.composeProject}-app-1`;
    const ok = await insertSchedule({
      id: "sc",
      projectId: "p",
      kind: "command",
      config: { containerName: container, command: "echo hi", timeoutSec: 5 },
    });
    const { status } = await runSchedule(ok, deps);
    expect(status).toBe("success");
    expect((await runRow("sc")).output).toContain(`ran \`sh -lc echo hi\` in ${container}`);

    const bad = await insertSchedule({
      id: "sc2",
      projectId: "p",
      kind: "command",
      config: { containerName: container, command: "HOME_EXEC_FAIL" },
    });
    const { status: badStatus } = await runSchedule(bad, deps);
    expect(badStatus).toBe("failed");
    expect((await runRow("sc2")).error).toMatch(/exited with code 1/);
  });

  it("command: unknown container fails with container_not_found", async () => {
    const s = await insertSchedule({
      id: "sc3",
      stackId: stack.id,
      kind: "command",
      config: { containerName: "no-such-container", command: "true" },
    });
    const { status } = await runSchedule(s, deps);
    expect(status).toBe("failed");
    expect((await runRow("sc3")).error).toMatch(/no container named/i);
  });

  it("cleanup: executes the selected categories and reports reclaimed bytes", async () => {
    const s = await insertSchedule({
      id: "scu",
      projectId: "p",
      kind: "cleanup",
      config: { categories: ["danglingImages", "exitedContainers"] },
    });
    const { status } = await runSchedule(s, deps);
    expect(status).toBe("success");
    expect((await runRow("scu")).output).toMatch(/^Reclaimed /);

    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "debloat.cleanup"));
    expect(audit).toBeDefined();
    expect(JSON.parse(audit.details!).source).toBe("schedule");
    expect(audit.bytesReclaimed).toBeGreaterThan(0);
  });

  it("cleanup: a second sweep is a successful no-op", async () => {
    const s = await insertSchedule({
      id: "scu2",
      projectId: "p",
      kind: "cleanup",
      config: { categories: ["danglingImages", "unusedImages", "orphanedVolumes", "exitedContainers", "buildCache"] },
    });
    const first = await runSchedule(s, deps);
    expect(first.status).toBe("success");
    expect((await runRow("scu2")).output).toMatch(/^Reclaimed /);

    // Removing exited containers can orphan their volumes / free their images,
    // so the plan converges over a few sweeps rather than after exactly one.
    let last = "";
    for (let i = 0; i < 4 && last !== "Nothing to clean up."; i++) {
      const run = await runSchedule(s, deps);
      expect(run.status).toBe("success");
      last = (await runRows("scu2")).at(-1)!.output!;
    }
    expect(last).toBe("Nothing to clean up.");
  });
});
