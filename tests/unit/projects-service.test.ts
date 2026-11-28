import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { createTestDb, type Db } from "@/lib/db/client";
import { projectContainers, projects } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import {
  containerLogs,
  createProject,
  getProjectEnv,
  invalidateStatsCache,
  loadGroups,
  putProjectEnv,
  runContainerAction,
  setProjectContainers,
} from "@/lib/projects/service";
import type { ProjectGroup } from "@/lib/docker/types";

let tmp: string;
let db: Db;
let client: MockDockerClient;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), "home-b1-"));
  process.env.HOME_DATA_DIR = tmp;
  process.env.HOME_DEMO_MODE = "true";
  db = createTestDb();
  client = createMockDocker({ dataDir: tmp });
  await ensureDemoSeed(db);
});

function groupByName(groups: ProjectGroup[], name: string): ProjectGroup {
  const g = groups.find((x) => x.name === name);
  if (!g) throw new Error(`group ${name} not found`);
  return g;
}

describe("demo seed + loadGroups", () => {
  it("is idempotent and seeds compose projects, a folder and auto groups", async () => {
    expect(await ensureDemoSeed(db)).toBe(false); // flag already written
    const projectRows = await db.select().from(projects);
    expect(projectRows.map((p) => p.slug).sort()).toEqual([
      "immich",
      "media",
      "utilities",
    ]);

    const overview = await loadGroups(db, client);
    expect(overview.demoMode).toBe(true);
    expect(overview.docker.reachable).toBe(true);
    const names = overview.groups.map((g) => g.name);
    for (const expected of [
      "Media",
      "Immich",
      "Utilities",
      "home-assistant",
      "monitoring",
      "old-nextcloud",
      "Ungrouped",
    ]) {
      expect(names).toContain(expected);
    }

    expect(groupByName(overview.groups, "Media").kind).toBe("compose");
    expect(groupByName(overview.groups, "Immich").kind).toBe("compose");
    expect(groupByName(overview.groups, "Utilities").kind).toBe("folder");
    expect(groupByName(overview.groups, "home-assistant").kind).toBe("auto");
    expect(groupByName(overview.groups, "monitoring").kind).toBe("auto");
    expect(groupByName(overview.groups, "old-nextcloud").kind).toBe("auto");

    const utilities = groupByName(overview.groups, "Utilities");
    expect(utilities.containers.map((c) => c.name).sort()).toEqual([
      "portainer",
      "uptime-kuma",
    ]);

    const ungrouped = groupByName(overview.groups, "Ungrouped");
    expect(ungrouped.containers.map((c) => c.name).sort()).toEqual([
      "hello-world",
      "whoami-test",
    ]);
  });

  it("computes group statuses", async () => {
    const { groups } = await loadGroups(db, client);
    expect(groupByName(groups, "Media").status).toBe("running");
    expect(groupByName(groups, "Immich").status).toBe("partial"); // ml container exited
    expect(groupByName(groups, "monitoring").status).toBe("degraded"); // prometheus restarting
    expect(groupByName(groups, "old-nextcloud").status).toBe("stopped");
    expect(groupByName(groups, "Utilities").status).toBe("running");
    expect(groupByName(groups, "Ungrouped").status).toBe("stopped");
  });
});

describe("stats: stale-while-revalidate", () => {
  it("cold cache does one bounded fill; stale values are served while a background refresh runs", async () => {
    // Drain any background refresh a previous test may have left in flight.
    await new Promise((r) => setTimeout(r, 10));
    invalidateStatsCache();

    let calls = 0;
    const orig = client.getStats.bind(client);
    client.getStats = async (id) => {
      calls++;
      return orig(id);
    };

    try {
      // Cold cache: one bounded inline fill, so first paint already has stats.
      const first = await loadGroups(db, client);
      const runningCount = (await client.listContainers()).filter((c) => c.state === "running").length;
      expect(calls).toBe(runningCount);
      const media1 = groupByName(first.groups, "Media");
      expect(media1.memBytes).toBeGreaterThan(0);
      const coldFetches = calls;

      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        // Past the 4s TTL — entries are stale but must still be served.
        vi.setSystemTime(Date.now() + 10_000);
        calls = 0;
        const second = await loadGroups(db, client);
        const media2 = groupByName(second.groups, "Media");
        // Served the same cached numbers without blocking on fresh fetches…
        expect(media2.memBytes).toBe(media1.memBytes);
        expect(media2.cpuPercent).toBe(media1.cpuPercent);
        // …while a background revalidation was kicked off (its first batch of
        // getStats calls has already been issued).
        expect(calls).toBeGreaterThan(0);

        // Let the refresh settle, then a third call is a fresh cache hit.
        await vi.advanceTimersByTimeAsync(0);
        vi.useRealTimers();
        await new Promise((r) => setTimeout(r, 10));
        calls = 0;
        const third = await loadGroups(db, client);
        expect(groupByName(third.groups, "Media").containers.length).toBeGreaterThan(0);
        expect(calls).toBe(0);
      } finally {
        vi.useRealTimers();
      }
      expect(coldFetches).toBe(runningCount);
    } finally {
      client.getStats = orig;
      invalidateStatsCache();
    }
  });
});

describe("compose import validation", () => {
  function writeCompose(dir: string, file: string, content: string): string {
    mkdirSync(dir, { recursive: true });
    const p = path.join(dir, file);
    writeFileSync(p, content, "utf8");
    return p;
  }

  it("rejects bad paths and files", async () => {
    await expect(
      createProject({ type: "compose", composePath: "relative/compose.yaml" }, { userId: null, db }),
    ).rejects.toMatchObject({ status: 400 });

    const wrongName = writeCompose(path.join(tmp, "w1"), "docker-compose.yml.bak", "services: {}\n");
    await expect(
      createProject({ type: "compose", composePath: wrongName }, { userId: null, db }),
    ).rejects.toMatchObject({ status: 400 });

    const badYaml = writeCompose(path.join(tmp, "w2"), "compose.yaml", "services: [unclosed\n");
    await expect(
      createProject({ type: "compose", composePath: badYaml }, { userId: null, db }),
    ).rejects.toMatchObject({ status: 400 });

    const noServices = writeCompose(path.join(tmp, "w3"), "compose.yaml", "name: nothing\n");
    await expect(
      createProject({ type: "compose", composePath: noServices }, { userId: null, db }),
    ).rejects.toMatchObject({ status: 400 });

    const missing = path.join(tmp, "w4", "compose.yaml");
    await expect(
      createProject({ type: "compose", composePath: missing }, { userId: null, db }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("derives the compose project from top-level name or normalized dirname", async () => {
    const named = writeCompose(
      path.join(tmp, "imports", "whatever-dir"),
      "compose.yaml",
      "name: My Custom_App!\nservices:\n  web:\n    image: nginx\n",
    );
    const p1 = await createProject({ type: "compose", composePath: named }, { userId: null, db });
    expect(p1.composeProject).toBe("my-custom_app"); // underscores are kept, runs of invalid chars collapse
    expect(p1.kind).toBe("compose");

    const dirOnly = writeCompose(
      path.join(tmp, "imports", "Cool Stack 2024"),
      "docker-compose.yml",
      "services:\n  db:\n    image: postgres\n",
    );
    const p2 = await createProject({ type: "compose", composePath: dirOnly }, { userId: null, db });
    expect(p2.composeProject).toBe("cool-stack-2024");
  });

  it("rejects a duplicate compose project with a 409-style error", async () => {
    const file = writeCompose(
      path.join(tmp, "imports", "dup"),
      "compose.yaml",
      "services:\n  one:\n    image: nginx\n",
    );
    await createProject({ type: "compose", composePath: file }, { userId: null, db });
    await expect(
      createProject({ type: "compose", composePath: file }, { userId: null, db }),
    ).rejects.toMatchObject({ status: 409 });
    // Registering an auto group by label hits the same guard.
    await expect(
      createProject(
        { type: "compose", composeProject: "dup" },
        { userId: null, db },
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("env files", () => {
  it("round-trips values, preserves comments, and rejects bad keys", async () => {
    const { groups } = await loadGroups(db, client);
    const media = groupByName(groups, "Media");
    const projectId = media.projectId!;

    const before = await getProjectEnv(projectId, db);
    expect(before.vars.length).toBeGreaterThan(0);
    expect(before.path).toContain(".env");

    const updated = before.vars.map((v) =>
      v.key === "TZ" ? { ...v, value: "America/New_York" } : v,
    );
    const saved = await putProjectEnv(projectId, updated, { userId: null, db });
    expect(saved.vars.find((v) => v.key === "TZ")?.value).toBe("America/New_York");

    // Comments in the file survive the rewrite.
    const text = readFileSync(saved.path, "utf8");
    expect(text).toContain("# Media stack");
    expect(text).toContain("TZ=America/New_York");

    await expect(
      putProjectEnv(projectId, [{ key: "BAD-KEY!", value: "x" }], { userId: null, db }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      putProjectEnv(
        projectId,
        [
          { key: "A", value: "1" },
          { key: "A", value: "2" },
        ],
        { userId: null, db },
      ),
    ).rejects.toMatchObject({ status: 400 });

    // Folder projects have no env.
    const utilities = groupByName(groups, "Utilities");
    await expect(getProjectEnv(utilities.projectId!, db)).rejects.toMatchObject({ status: 400 });
  });
});

describe("container actions", () => {
  it("skips no-ops and reports unknown ids", async () => {
    const containers = await client.listContainers();
    const jellyfin = containers.find((c) => c.name === "jellyfin")!;
    const exited = containers.find((c) => c.name === "whoami-test")!;

    const out = await runContainerAction(
      "start",
      [jellyfin.id, exited.id, "no-such-container"],
      { userId: null, db, client },
    );
    const byId = new Map(out.results.map((r) => [r.id, r]));
    expect(byId.get(jellyfin.id)?.skipped).toBe(true);
    expect(byId.get(exited.id)?.ok).toBe(true);
    expect(byId.get(exited.id)?.skipped).toBeUndefined();
    expect(byId.get("no-such-container")?.ok).toBe(false);

    // whoami-test is now running → stop works, second stop is a no-op.
    const stop1 = await runContainerAction("stop", [exited.id], { userId: null, db, client });
    expect(stop1.results[0].ok).toBe(true);
    const stop2 = await runContainerAction("stop", [exited.id], { userId: null, db, client });
    expect(stop2.results[0].skipped).toBe(true);
  });

  it("serves logs with clamped tail", async () => {
    const containers = await client.listContainers();
    const jellyfin = containers.find((c) => c.name === "jellyfin")!;
    const { lines } = await containerLogs(jellyfin.id, 5, client);
    expect(lines.length).toBeGreaterThan(0);
    await expect(containerLogs("missing-id", 200, client)).rejects.toMatchObject({ status: 404 });
  });
});

describe("folder assignments", () => {
  it("rejects unknown containers and accepts any project (v3)", async () => {
    const { groups } = await loadGroups(db, client);
    const utilities = groupByName(groups, "Utilities");

    await expect(
      setProjectContainers(utilities.projectId!, ["no-such-container"], { userId: null, db, client }),
    ).rejects.toMatchObject({ status: 400 });

    await setProjectContainers(utilities.projectId!, ["uptime-kuma", "grafana"], {
      userId: null,
      db,
      client,
    });

    const rows = await db
      .select()
      .from(projectContainers)
      .where(eq(projectContainers.projectId, utilities.projectId!));
    expect(rows.map((r) => r.containerName).sort()).toEqual(["grafana", "uptime-kuma"]);

    // Manual folder assignment wins over the auto compose group.
    const after = await loadGroups(db, client);
    expect(groupByName(after.groups, "Utilities").containers.map((c) => c.name)).toContain("grafana");
    expect(groupByName(after.groups, "monitoring").containers.map((c) => c.name)).not.toContain("grafana");
  });
});
