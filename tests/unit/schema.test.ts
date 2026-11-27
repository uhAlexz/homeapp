import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb, type Db } from "@/lib/db/client";
import {
  instanceSettings,
  projectContainers,
  projects,
  users,
} from "@/lib/db/schema";
import { getInstanceSettings, updateInstanceSettings } from "@/lib/db/settings";
import { writeAudit, listAudit } from "@/lib/db/audit";
import { eq } from "drizzle-orm";

let db: Db;

beforeEach(() => {
  db = createTestDb();
});

describe("schema", () => {
  it("applies migrations and creates all tables", async () => {
    const tables = db.$client
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[];
    const names = tables.map((t) => t.name);
    for (const t of [
      "users",
      "sessions",
      "instance_settings",
      "projects",
      "project_containers",
      "audit_log",
    ]) {
      expect(names).toContain(t);
    }
  });

  it("enforces unique usernames", async () => {
    const insert = () =>
      db.insert(users).values({
        id: randomUUID(),
        username: "dupe",
        passwordHash: "x",
        createdAt: new Date(),
      });
    await insert();
    await expect(insert()).rejects.toThrow();
  });

  it("enforces the project_containers composite primary key", async () => {
    const projectId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      name: "Web",
      slug: "web",
      kind: "compose",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(projectContainers).values({
      projectId,
      containerName: "web-app",
    });
    await expect(
      db.insert(projectContainers).values({
        projectId,
        containerName: "web-app",
      }),
    ).rejects.toThrow();
    // A different container name for the same project is fine.
    await db.insert(projectContainers).values({
      projectId,
      containerName: "web-db",
    });
  });

  it("cascades project_containers when a project is deleted", async () => {
    const projectId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      name: "Web",
      slug: "web",
      kind: "folder",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(projectContainers).values({
      projectId,
      containerName: "c1",
    });
    await db.delete(projects).where(eq(projects.id, projectId));
    const rows = await db.select().from(projectContainers);
    expect(rows).toHaveLength(0);
  });
});

describe("instance settings", () => {
  it("creates the defaults row on first read", async () => {
    const s = await getInstanceSettings(db);
    expect(s.id).toBe(1);
    expect(s.title).toBe("Home");
    expect(s.slogan).toBe("There's nothing like Home.");
    expect(s.accent).toBe("#F2B544");
    const all = await db.select().from(instanceSettings);
    expect(all).toHaveLength(1);
  });

  it("is idempotent", async () => {
    await getInstanceSettings(db);
    await getInstanceSettings(db);
    const all = await db.select().from(instanceSettings);
    expect(all).toHaveLength(1);
  });

  it("applies validated updates", async () => {
    const s = await updateInstanceSettings(
      { title: "Manor", accent: "#4fc3d9", logoPreset: "server" },
      db,
    );
    expect(s.title).toBe("Manor");
    expect(s.accent).toBe("#4FC3D9");
    expect(s.logoPreset).toBe("server");
    expect(s.logoType).toBe("preset");
  });
});

describe("audit log", () => {
  it("writes and lists entries newest-first", async () => {
    await writeAudit({ action: "first", target: "a" }, db);
    await new Promise((r) => setTimeout(r, 5));
    await writeAudit({ action: "second", target: "b", bytesReclaimed: 1024 }, db);
    const all = await listAudit({}, db);
    expect(all.map((e) => e.action)).toEqual(["second", "first"]);
    expect(all[0].bytesReclaimed).toBe(1024);
  });

  it("filters by action and respects limit", async () => {
    await writeAudit({ action: "a.x" }, db);
    await writeAudit({ action: "b.y" }, db);
    await writeAudit({ action: "a.x" }, db);
    const filtered = await listAudit({ action: "a.x" }, db);
    expect(filtered).toHaveLength(2);
    const limited = await listAudit({ limit: 1 }, db);
    expect(limited).toHaveLength(1);
  });
});
