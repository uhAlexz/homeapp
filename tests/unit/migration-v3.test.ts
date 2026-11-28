import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { findMigrationsFolder } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";

/** Build a migrations folder containing only the first `count` journal entries. */
function partialMigrations(count: number): string {
  const src = findMigrationsFolder()!;
  const dir = mkdtempSync(path.join(tmpdir(), "home-mig-"));
  cpSync(src, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

describe("migration 0002 (platform v3)", () => {
  it("creates one local stack per legacy compose project and keeps folders and assignments", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });

    // Old schema (v2: migrations 0000 + 0001).
    migrate(db, { migrationsFolder: partialMigrations(2) });
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).not.toContain("stacks");

    const now = Date.now();
    const insert = sqlite.prepare(
      "INSERT INTO projects (id, name, slug, kind, compose_path, compose_project, description, icon, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insert.run("p-media", "Media", "media", "compose", "/srv/media/compose.yaml", "media", null, "flame", now, now);
    insert.run("p-label", "Monitoring", "monitoring", "compose", null, "my_monitoring", "desc", null, now - 1000, now);
    insert.run("p-folder", "Utilities", "utilities", "folder", null, null, null, "server", now, now);
    sqlite.prepare("INSERT INTO project_containers (project_id, container_name) VALUES (?, ?)").run("p-folder", "portainer");
    sqlite.prepare("INSERT INTO project_containers (project_id, container_name) VALUES (?, ?)").run("p-folder", "uptime-kuma");

    // Upgrade to the full set.
    migrate(db, { migrationsFolder: findMigrationsFolder()! });

    const stacks = sqlite.prepare("SELECT * FROM stacks ORDER BY compose_project").all() as Record<string, unknown>[];
    expect(stacks).toHaveLength(2);
    expect(stacks[0]).toMatchObject({
      project_id: "p-media",
      name: "Media",
      slug: "media",
      compose_project: "media",
      source: "local",
      compose_path: "/srv/media/compose.yaml",
      managed: 0,
      template_id: null,
      git: null,
    });
    expect(stacks[1]).toMatchObject({
      project_id: "p-label",
      name: "Monitoring",
      slug: "my-monitoring",
      compose_project: "my_monitoring",
      compose_path: null,
      created_at: now - 1000,
    });
    expect(String(stacks[0].id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    // Legacy rows survive untouched, including manual assignments.
    expect((sqlite.prepare("SELECT count(*) AS n FROM projects").get() as { n: number }).n).toBe(3);
    expect(
      (sqlite.prepare("SELECT container_name FROM project_containers ORDER BY container_name").all() as { container_name: string }[]).map((r) => r.container_name),
    ).toEqual(["portainer", "uptime-kuma"]);

    // New tables exist with their indexes.
    const all = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index')").all() as { name: string }[]).map((t) => t.name);
    for (const name of [
      "deployments",
      "integrations",
      "domains",
      "schedules",
      "schedule_runs",
      "backups",
      "stacks_compose_project_unique",
      "deployments_stack_started_idx",
      "schedules_next_run_at_idx",
    ]) {
      expect(all).toContain(name);
    }

    // Deleting a project cascades to its stacks.
    sqlite.prepare("DELETE FROM projects WHERE id = 'p-media'").run();
    expect((sqlite.prepare("SELECT count(*) AS n FROM stacks").get() as { n: number }).n).toBe(1);
  });

  it("enforces unique compose projects across stacks", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder: findMigrationsFolder()! });
    const now = Date.now();
    sqlite
      .prepare("INSERT INTO projects (id, name, slug, kind, created_at, updated_at) VALUES ('p', 'P', 'p', 'folder', ?, ?)")
      .run(now, now);
    const ins = sqlite.prepare(
      "INSERT INTO stacks (id, project_id, name, slug, compose_project, source, managed, created_at, updated_at) VALUES (?, 'p', ?, ?, ?, 'inline', 1, ?, ?)",
    );
    ins.run("s1", "A", "a", "same", now, now);
    expect(() => ins.run("s2", "B", "b", "same", now, now)).toThrow(/UNIQUE/);
    expect(() => ins.run("s3", "A2", "a", "other", now, now)).toThrow(/UNIQUE/); // slug unique per project
  });
});
