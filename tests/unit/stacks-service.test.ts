import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { auditLog, projects, stacks } from "@/lib/db/schema";
import { enqueueDeployment, resetDeployEngineForTests, waitForDeployment } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { loadGroups } from "@/lib/projects/service";
import {
  createProject,
  createProjectWithStack,
  createStack,
  deleteStack,
  getStackCompose,
  getStackEnv,
  listStacks,
  loadProjectDetail,
  putStackEnv,
  updateStackCompose,
} from "@/lib/stacks/service";

let db: Db;
let dir: string;
let docker: MockDockerClient;

beforeEach(() => {
  resetDeployEngineForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-stacks-"));
  docker = createMockDocker({ dataDir: dir });
});

const deps = () => ({ db, dataDir: dir, docker, runner: new MockComposeRunner({ docker, stepDelayMs: 0 }) });
const COMPOSE = "services:\n  app:\n    image: ghcr.io/acme/app:${TAG}\n    ports: ['8085:80']\n";

describe("stacks service", () => {
  it("creates a project with a managed inline stack and files under HOME_DATA_DIR/projects", async () => {
    const { project, stack } = await createProjectWithStack(
      { name: "My App", icon: "server", stack: { source: "inline", compose: COMPOSE, env: "TAG=1.0\nAPI_KEY=supersecret\n" } },
      deps(),
    );
    expect(project).toMatchObject({ slug: "my-app", kind: "compose" });
    expect(stack).toMatchObject({ name: "main", slug: "main", composeProject: "my-app", source: "inline", managed: true });
    expect(stack.composePath).toBe(path.join(dir, "projects", "my-app", "main", "compose.yaml"));
    expect(readFileSync(stack.composePath!, "utf8")).toBe(COMPOSE);
    expect(readFileSync(path.join(path.dirname(stack.composePath!), ".env"), "utf8")).toContain("TAG=1.0");

    // Second stack: <project>-<stack>, unique slug.
    const second = await createStack(project.slug, { source: "inline", name: "Main", compose: "services:\n  db:\n    image: postgres:16\n" }, deps());
    expect(second).toMatchObject({ slug: "main-2", composeProject: "my-app-main-2" });
    expect((await listStacks(project.id, db)).map((s) => s.slug)).toEqual(["main", "main-2"]);

    // Audit rows never contain env values.
    const audit = JSON.stringify(await db.select().from(auditLog));
    expect(audit).toContain("API_KEY");
    expect(audit).not.toContain("supersecret");
  });

  it("validates YAML and services before writing anything", async () => {
    await expect(
      createProjectWithStack({ name: "Broken", stack: { source: "inline", compose: "services:\n  a:\n    ports: ['1:1']\n" } }, deps()),
    ).rejects.toMatchObject({ status: 400, code: "invalid_compose", field: "compose" });
    expect(await db.select().from(projects)).toHaveLength(0);
    expect(existsSync(path.join(dir, "projects", "broken"))).toBe(false);
  });

  it("avoids compose labels already used by unregistered containers", async () => {
    const p = await createProject({ name: "Monitoring" }, deps()); // demo containers use the "monitoring" label
    const s = await createStack(p.id, { source: "inline", compose: COMPOSE }, deps());
    expect(s.composeProject).toBe("monitoring-2");
  });

  it("updates compose atomically with a .bak and rejects invalid content", async () => {
    const { stack } = await createProjectWithStack({ name: "Edit", stack: { source: "inline", compose: COMPOSE, env: "TAG=1\n" } }, deps());
    const next = "services:\n  app:\n    image: nginx:1.27\n";
    const res = await updateStackCompose(stack.id, next, deps());
    expect(res.validation.ok).toBe(true);
    expect(readFileSync(stack.composePath!, "utf8")).toBe(next);
    expect(readFileSync(`${stack.composePath}.bak`, "utf8")).toBe(COMPOSE);
    await expect(updateStackCompose(stack.id, "services: [", deps())).rejects.toMatchObject({ status: 400, code: "invalid_compose" });
    expect(readFileSync(stack.composePath!, "utf8")).toBe(next);
    const got = await getStackCompose(stack.id, deps());
    expect(got.validation.services?.map((s) => s.name)).toEqual(["app"]);

    await putStackEnv(stack.id, [{ key: "TAG", value: "2" }, { key: "NEW", value: "x" }], deps());
    expect((await getStackEnv(stack.id, deps())).vars).toEqual([
      { key: "TAG", value: "2" },
      { key: "NEW", value: "x" },
    ]);
    await expect(putStackEnv(stack.id, [{ key: "BAD-KEY", value: "x" }], deps())).rejects.toMatchObject({ status: 400 });
  });

  it("deletes managed files (optionally running down) but never local files", async () => {
    const { project, stack } = await createProjectWithStack({ name: "Gone", stack: { source: "inline", compose: COMPOSE, env: "TAG=1\n" } }, deps());
    const d = await enqueueDeployment({ stackId: stack.id, trigger: "create" }, deps());
    expect((await waitForDeployment(d.id)).status).toBe("success");
    expect(docker.composeProjectContainers("gone")).toHaveLength(1);
    const res = await deleteStack(stack.id, { down: true }, deps());
    expect(res.removedFiles).toBe(true);
    expect(existsSync(path.dirname(stack.composePath!))).toBe(false);
    expect(docker.composeProjectContainers("gone")).toHaveLength(0);
    expect(await db.select().from(stacks)).toHaveLength(0);

    // Local stack: the user's file stays.
    const localDir = path.join(dir, "elsewhere", "app");
    mkdirSync(localDir, { recursive: true });
    const localFile = path.join(localDir, "compose.yaml");
    writeFileSync(localFile, "services:\n  a:\n    image: nginx\n", "utf8");
    const local = await createStack(project.id, { source: "local", composePath: localFile }, deps());
    expect(local).toMatchObject({ source: "local", managed: false, composeProject: "app" });
    await expect(createStack(project.id, { source: "local", composePath: localFile }, deps())).rejects.toMatchObject({ status: 409 });
    const r2 = await deleteStack(local.id, {}, deps());
    expect(r2.removedFiles).toBe(false);
    expect(existsSync(localFile)).toBe(true);
  });

  it("builds groups and project detail from stacks (multi-stack project = cluster)", async () => {
    const { project, stack } = await createProjectWithStack({ name: "Cluster", stack: { source: "inline", compose: COMPOSE, env: "TAG=1\n" } }, deps());
    const db2 = await createStack(project.id, { source: "inline", name: "db", compose: "services:\n  pg:\n    image: postgres:16\n" }, deps());
    for (const s of [stack, db2]) await waitForDeployment((await enqueueDeployment({ stackId: s.id, trigger: "create" }, deps())).id);

    const { groups } = await loadGroups(db, docker);
    const g = groups.find((x) => x.projectId === project.id)!;
    expect(g).toMatchObject({ slug: "cluster", kind: "compose", composeProject: "cluster", total: 2, status: "running" });
    expect(g.stacks.map((s) => [s.slug, s.containerCount, s.status, s.latestDeployment?.status])).toEqual([
      ["main", 1, "running", "success"],
      ["db", 1, "running", "success"],
    ]);

    const detail = await loadProjectDetail("cluster", deps());
    expect(detail.project.id).toBe(project.id);
    expect(detail.stacks.map((s) => s.summary?.containerCount)).toEqual([1, 1]);
    await expect(loadProjectDetail("nope", deps())).rejects.toMatchObject({ status: 404 });
  });
});
