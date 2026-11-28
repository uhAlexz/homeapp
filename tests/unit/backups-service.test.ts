import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetBackupEngineForTests } from "@/lib/backups/engine";
import {
  createBackup,
  createBackupSchema,
  deleteBackup,
  getBackupView,
  listProjectBackups,
  resolveBackupDownload,
  restoreBackup,
  restoreBackupSchema,
  type BackupServiceDeps,
} from "@/lib/backups/service";
import { createTestDb, type Db } from "@/lib/db/client";
import { auditLog, backups, projects, type Stack } from "@/lib/db/schema";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { createStack } from "@/lib/stacks/service";

const COMPOSE = "services:\n  app:\n    image: nginx\n    volumes:\n      - data:/data\nvolumes:\n  data:\n";

describe("backups service", () => {
  let db: Db;
  let dir: string;
  let docker: MockDockerClient;
  let deps: BackupServiceDeps;
  let stack: Stack;
  let volume: string;

  beforeEach(async () => {
    resetBackupEngineForTests();
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-backupsvc-"));
    docker = createMockDocker({ dataDir: dir });
    deps = { db, docker, dataDir: dir, userId: "u1" };
    const now = new Date();
    await db.insert(projects).values({ id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now });
    stack = await createStack("p", { source: "inline", compose: COMPOSE }, { db, dataDir: dir, docker });
    volume = `${stack.composeProject}_data`;
    docker.upsertComposeProject(
      stack.composeProject,
      [{ name: "app", image: "nginx", volumes: [volume] }],
      stack.composePath!,
    );
  });

  const archiveAbs = (rel: string) => path.join(dir, "backups", ...rel.split("/"));
  const waitForFinal = async (id: string) => {
    await vi.waitFor(
      async () => {
        const [row] = await db.select().from(backups).where(eq(backups.id, id));
        expect(["success", "failed"]).toContain(row.status);
      },
      { timeout: 5_000 },
    );
    return (await db.select().from(backups).where(eq(backups.id, id)).limit(1))[0];
  };

  it("createBackup queues a run that lands as success, with audit + summary", async () => {
    const view = await createBackup(
      "p",
      { stackId: stack.id, volumes: "all", includeFiles: true, stopContainers: false },
      deps,
    );
    expect(view).toMatchObject({ stackId: stack.id, stackName: stack.name, volumes: [volume], trigger: "manual" });
    expect(["queued", "running", "success"]).toContain(view.status);

    const done = await waitForFinal(view.id);
    expect(done.status).toBe("success");

    const listed = await listProjectBackups("p", deps);
    expect(listed.summary.count).toBe(1);
    expect(listed.summary.totalBytes).toBeGreaterThan(0);
    expect(listed.summary.lastSuccessAt).not.toBeNull();
    expect(listed.backups[0].id).toBe(view.id);
    expect(listed.backups[0].includeFiles).toBe(true);
    expect(listed.storage.dir).toBe(path.join(dir, "backups"));

    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "backup.create"));
    expect(audit).toBeDefined();
    expect(audit.userId).toBe("u1");
  });

  it("createBackup rejects stacks of other projects and unknown volumes", async () => {
    await db.insert(projects).values({ id: "q", name: "Q", slug: "q", kind: "folder", createdAt: new Date(), updatedAt: new Date() });
    await expect(
      createBackup("q", { stackId: stack.id, volumes: "all", includeFiles: true, stopContainers: false }, deps),
    ).rejects.toMatchObject({ status: 400, code: "invalid_stack", field: "stackId" });
    await expect(
      createBackup("p", { stackId: stack.id, volumes: ["bogus"], includeFiles: false, stopContainers: false }, deps),
    ).rejects.toMatchObject({ status: 400, code: "unknown_volume" });
  });

  it("restore requires confirm in the schema and a finished backup", async () => {
    expect(createBackupSchema.parse({ stackId: "s" }).volumes).toBe("all");
    expect(restoreBackupSchema.safeParse({ mode: "replace", confirm: false }).success).toBe(false);
    expect(restoreBackupSchema.parse({ mode: "merge", confirm: true })).toEqual({ mode: "merge", confirm: true });

    const view = await createBackup("p", { stackId: stack.id, volumes: "all", includeFiles: false, stopContainers: false }, deps);
    await waitForFinal(view.id);

    const state = await restoreBackup(view.id, { mode: "merge", confirm: true }, deps);
    expect(["running", "success"]).toContain(state.status);
    expect(state.mode).toBe("merge");
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "backup.restore"));
    expect(audit).toBeDefined();
  });

  it("deleteBackup removes the row, archive and sibling manifest", async () => {
    const view = await createBackup("p", { stackId: stack.id, volumes: "all", includeFiles: false, stopContainers: false }, deps);
    const done = await waitForFinal(view.id);
    const manifest = archiveAbs(done.path!).replace(/\.tar\.gz$/, ".manifest.json");
    expect(existsSync(archiveAbs(done.path!))).toBe(true);
    expect(existsSync(manifest)).toBe(true);

    await deleteBackup(view.id, deps);
    expect(await db.select().from(backups).where(eq(backups.id, view.id))).toHaveLength(0);
    expect(existsSync(archiveAbs(done.path!))).toBe(false);
    expect(existsSync(manifest)).toBe(false);
  });

  it("deleteBackup refuses while the row is in flight", async () => {
    await db
      .insert(backups)
      .values({ id: "q1", stackId: stack.id, volumes: [], status: "running", path: null, startedAt: new Date(), trigger: "manual" });
    await expect(deleteBackup("q1", deps)).rejects.toMatchObject({ status: 409, code: "backup_busy" });
  });

  it("resolveBackupDownload returns the file and rejects tampered paths", async () => {
    const view = await createBackup("p", { stackId: stack.id, volumes: "all", includeFiles: false, stopContainers: false }, deps);
    const done = await waitForFinal(view.id);

    const dl = await resolveBackupDownload(view.id, deps);
    expect(dl.filePath).toBe(archiveAbs(done.path!));
    expect(dl.fileName).toBe(path.basename(done.path!));
    expect(dl.size).toBe(done.bytes);

    // A tampered stored path can never escape the backup dir.
    await db.update(backups).set({ path: "../evil.tar.gz" }).where(eq(backups.id, view.id));
    await expect(resolveBackupDownload(view.id, deps)).rejects.toMatchObject({ status: 404, code: "archive_missing" });
  });

  it("getBackupView exposes progress/restore state and 404s on unknown ids", async () => {
    await expect(getBackupView("nope", deps)).rejects.toMatchObject({ status: 404 });
    const view = await createBackup("p", { stackId: stack.id, volumes: "all", includeFiles: false, stopContainers: false }, deps);
    await waitForFinal(view.id);
    const got = await getBackupView(view.id, deps);
    expect(got.status).toBe("success");
    expect(got.error).toBeNull();
  });
});
