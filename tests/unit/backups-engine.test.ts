import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  parseBackupError,
  pruneBackups,
  recoverInterruptedBackups,
  resetBackupEngineForTests,
  resolveArchivePath,
  runBackup,
  startRestore,
  toBackupView,
  type BackupDeps,
} from "@/lib/backups/engine";
import { parseTarEntries } from "@/lib/backups/tar";
import { createTestDb, type Db } from "@/lib/db/client";
import { backups, deployments, projects, type Project, type Stack } from "@/lib/db/schema";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { createStack } from "@/lib/stacks/service";

const COMPOSE = "services:\n  app:\n    image: nginx\n    volumes:\n      - data:/data\nvolumes:\n  data:\n";

describe("backup engine (demo docker)", () => {
  let db: Db;
  let dir: string;
  let docker: MockDockerClient;
  let deps: BackupDeps;
  let project: Project;
  let stack: Stack;
  let volume: string;

  beforeEach(async () => {
    resetBackupEngineForTests();
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-backups-"));
    docker = createMockDocker({ dataDir: dir });
    deps = { db, docker, dataDir: dir };
    const now = new Date();
    await db.insert(projects).values({ id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now });
    stack = await createStack("p", { source: "inline", compose: COMPOSE }, { db, dataDir: dir, docker });
    project = (await db.select().from(projects).where(eq(projects.id, "p")).limit(1))[0];
    // One running container mounting the volume, like `compose up` leaves behind.
    volume = `${stack.composeProject}_data`;
    docker.upsertComposeProject(
      stack.composeProject,
      [{ name: "app", image: "nginx", volumes: [volume] }],
      stack.composePath!,
    );
  });

  const archiveAbs = (rel: string) => path.join(dir, "backups", ...rel.split("/"));
  const manifestAbs = (rel: string) => archiveAbs(rel).replace(/\.tar\.gz$/, ".manifest.json");

  it("runs a demo backup: success row, real .tar.gz + manifest.json sibling", async () => {
    const done = await runBackup(
      { stack, project, volumes: "all", includeFiles: true, stopContainers: false, trigger: "manual" },
      deps,
    );
    expect(done.status).toBe("success");
    expect(done.path).toMatch(/^p\/main\/\d{8}-\d{6}-[0-9a-f]{6}\.tar\.gz$/);
    expect(done.bytes).toBeGreaterThan(0);
    expect(done.error).toBeNull();

    const archive = archiveAbs(done.path!);
    expect(existsSync(archive)).toBe(true);
    expect(existsSync(manifestAbs(done.path!))).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestAbs(done.path!), "utf8"));
    expect(manifest).toMatchObject({ format: "home-backup/1", backupId: done.id, includeFiles: true });
    expect(manifest.project).toMatchObject({ id: "p", slug: "p" });
    expect(manifest.stack).toMatchObject({ id: stack.id, composeProject: stack.composeProject });
    expect(manifest.volumes.map((v: { name: string }) => v.name)).toEqual([volume]);
    expect(manifest.files).toContain("files/compose.yaml");

    const entries = parseTarEntries(gunzipSync(readFileSync(archive)));
    const names = entries.map((e) => e.name);
    expect(names).toContain("manifest.json");
    expect(names).toContain(`volumes/${volume}/demo-data.txt`);
    expect(names).toContain("files/compose.yaml");
    const inTarManifest = JSON.parse(entries.find((e) => e.name === "manifest.json")!.data.toString("utf8"));
    expect(inTarManifest.backupId).toBe(done.id);

    const view = toBackupView(done, stack.name, manifest);
    expect(view.stackName).toBe(stack.name);
    expect(view.volumes).toEqual([volume]);
    expect(view.durationMs).not.toBeNull();
  });

  it("refuses unknown volume names before creating a row", async () => {
    await expect(
      runBackup({ stack, project, volumes: ["nope"], includeFiles: false, stopContainers: false, trigger: "manual" }, deps),
    ).rejects.toMatchObject({ status: 400, code: "unknown_volume", field: "volumes" });
    expect(await db.select().from(backups)).toHaveLength(0);
  });

  it("refuses when there is nothing to back up", async () => {
    await expect(
      runBackup({ stack, project, volumes: [], includeFiles: false, stopContainers: false, trigger: "manual" }, deps),
    ).rejects.toMatchObject({ status: 400, code: "nothing_to_backup" });
    expect(await db.select().from(backups)).toHaveLength(0);
  });

  it("stopContainers stops volume users and restarts them, recorded in the manifest", async () => {
    const done = await runBackup(
      { stack, project, volumes: "all", includeFiles: false, stopContainers: true, trigger: "manual" },
      deps,
    );
    expect(done.status).toBe("success");
    const containers = docker.composeProjectContainers(stack.composeProject);
    expect(containers[0].state).toBe("running"); // restarted afterwards
    const manifest = JSON.parse(readFileSync(manifestAbs(done.path!), "utf8"));
    expect(manifest.stoppedContainers).toContain(containers[0].name);
  });

  it("pruneBackups keeps the newest N archives and deletes rows + files", async () => {
    const dirRel = path.join(dir, "backups", "p", "main");
    mkdirSync(dirRel, { recursive: true });
    for (let i = 0; i < 4; i++) {
      const rel = `p/main/2026010${i}-000000-abcd${i}.tar.gz`;
      writeFileSync(archiveAbs(rel), `archive-${i}`);
      writeFileSync(manifestAbs(rel), "{}");
      await db.insert(backups).values({
        id: `b${i}`,
        stackId: stack.id,
        volumes: [volume],
        status: "success",
        bytes: 10,
        path: rel,
        startedAt: new Date(1_700_000_000_000 + i * 1000),
        finishedAt: new Date(1_700_000_000_000 + i * 1000),
        trigger: "schedule",
      });
    }
    const pruned = await pruneBackups(stack.id, 2, deps);
    expect(pruned).toBe(2);
    const rows = await db.select().from(backups).where(eq(backups.stackId, stack.id));
    expect(rows.map((r) => r.id).sort()).toEqual(["b2", "b3"]);
    expect(existsSync(archiveAbs("p/main/20260100-000000-abcd0.tar.gz"))).toBe(false);
    expect(existsSync(manifestAbs("p/main/20260101-000000-abcd1.tar.gz"))).toBe(false);
    expect(existsSync(archiveAbs("p/main/20260103-000000-abcd3.tar.gz"))).toBe(true);
  });

  it("recoverInterruptedBackups fails leftover queued/running rows", async () => {
    const now = new Date();
    await db.insert(backups).values([
      { id: "q", stackId: stack.id, volumes: [], status: "queued", path: null, startedAt: now, trigger: "manual" },
      { id: "r", stackId: stack.id, volumes: [], status: "running", path: null, startedAt: now, trigger: "schedule" },
      { id: "s", stackId: stack.id, volumes: [], status: "success", path: "x.tar.gz", startedAt: now, finishedAt: now, trigger: "manual" },
    ]);
    expect(await recoverInterruptedBackups(db)).toBe(2);
    const rows = await db.select().from(backups);
    expect(rows.find((r) => r.id === "q")!.status).toBe("failed");
    expect(rows.find((r) => r.id === "r")!.status).toBe("failed");
    expect(parseBackupError(rows.find((r) => r.id === "q")!.error)?.code).toBe("interrupted");
    expect(rows.find((r) => r.id === "s")!.status).toBe("success");
  });

  it("resolveArchivePath confines downloads to the backup dir", () => {
    const root = path.join(dir, "backups");
    expect(resolveArchivePath(root, "p/main/x.tar.gz")).toBe(path.join(root, "p", "main", "x.tar.gz"));
    expect(resolveArchivePath(root, "../evil.tar.gz")).toBeNull();
    expect(resolveArchivePath(root, "p/../../evil.tar.gz")).toBeNull();
    expect(resolveArchivePath(root, "p/main/x.txt")).toBeNull();
    expect(resolveArchivePath(root, "")).toBeNull();
    expect(resolveArchivePath(root, null)).toBeNull();
  });

  it("restore refuses while a deployment runs, then restores in demo mode", async () => {
    const done = await runBackup(
      { stack, project, volumes: "all", includeFiles: true, stopContainers: false, trigger: "manual" },
      deps,
    );
    expect(done.status).toBe("success");

    await db.insert(deployments).values({
      id: "d1",
      stackId: stack.id,
      status: "running",
      trigger: "manual",
      startedAt: new Date(),
    });
    await expect(startRestore(done, { mode: "replace" }, deps)).rejects.toMatchObject({
      status: 409,
      code: "deployment_running",
    });
    await db.update(deployments).set({ status: "success", finishedAt: new Date() }).where(eq(deployments.id, "d1"));

    const { restore, done: restoreDone } = await startRestore(done, { mode: "replace" }, deps);
    expect(restore.status).toBe("running");
    const final = await restoreDone;
    expect(final.status).toBe("success");
    expect(final.mode).toBe("replace");

    // A second restore right after also works (first one finished).
    const again = await startRestore(done, { mode: "merge" }, deps);
    expect((await again.done).status).toBe("success");
  });

  it("restore reports a gone archive as archive_missing", async () => {
    const done = await runBackup(
      { stack, project, volumes: "all", includeFiles: false, stopContainers: false, trigger: "manual" },
      deps,
    );
    rmSync(archiveAbs(done.path!));
    await expect(startRestore(done, { mode: "merge" }, deps)).rejects.toMatchObject({ status: 404, code: "archive_missing" });
  });

  it("only finished backups restore", async () => {
    await db
      .insert(backups)
      .values({ id: "f", stackId: stack.id, volumes: [], status: "failed", path: null, startedAt: new Date(), trigger: "manual" });
    const [row] = await db.select().from(backups).where(eq(backups.id, "f")).limit(1);
    await expect(startRestore(row, { mode: "replace" }, deps)).rejects.toMatchObject({ status: 400, code: "not_restorable" });
  });
});
