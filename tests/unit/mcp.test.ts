import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMcpToolRegistry, isSnakeCase, type McpToolContext, type McpToolRegistry } from "@/lib/adapters";
import { setComposeRunnerForTests } from "@/lib/compose";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { deployments, domains } from "@/lib/db/schema";
import { resetDeployEngineForTests } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { registerHomeTools } from "@/lib/mcp/tools";
import { createProjectWithStack } from "@/lib/stacks/service";
import { eq } from "drizzle-orm";

let db: Db;
let dir: string;
let docker: MockDockerClient;
let registry: McpToolRegistry;

const saved = { key: process.env.HOME_SECRET_KEY, dir: process.env.HOME_DATA_DIR };
beforeAll(() => {
  process.env.HOME_SECRET_KEY = randomBytes(32).toString("base64");
  process.env.HOME_DATA_DIR = mkdtempSync(path.join(tmpdir(), "home-mcp-env-"));
});
afterAll(() => {
  if (saved.key === undefined) delete process.env.HOME_SECRET_KEY;
  else process.env.HOME_SECRET_KEY = saved.key;
  process.env.HOME_DATA_DIR = saved.dir;
  setComposeRunnerForTests(undefined);
});

beforeEach(() => {
  resetDeployEngineForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-mcp-"));
  docker = createMockDocker({ dataDir: dir });
  setComposeRunnerForTests(new MockComposeRunner({ docker, stepDelayMs: 0 }));
  registry = registerHomeTools(createMcpToolRegistry(), { db, dataDir: dir, docker });
});

const ctx = (over: Partial<McpToolContext> = {}): McpToolContext => ({
  userId: "u-test",
  dryRun: false,
  ...over,
});

const SIMPLE_COMPOSE = `services:
  web:
    image: traefik/whoami:latest
`;

async function seedStack(name = "web") {
  const { project, stack } = await createProjectWithStack(
    { name, stack: { source: "inline", name: "main", compose: SIMPLE_COMPOSE } },
    { db, dataDir: dir, docker },
  );
  return { project, stack };
}

// ---------------------------------------------------------------------------

describe("Home MCP registry", () => {
  it("lists nine snake_case tools with input schemas and destructive flags", () => {
    const tools = registry.list();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "cancel_deployment",
      "create_backup",
      "debloat_cleanup",
      "debloat_scan",
      "deploy_stack",
      "get_project",
      "list_backups",
      "list_domains",
      "list_projects",
    ]);
    for (const t of tools) {
      expect(isSnakeCase(t.name)).toBe(true);
      expect(t.inputSchema.type).toBe("object");
      expect(t.title).toBeTruthy();
      expect(t.description).toBeTruthy();
    }
    const mutating = tools.filter((t) => t.destructive).map((t) => t.name).sort();
    expect(mutating).toEqual(["cancel_deployment", "create_backup", "debloat_cleanup", "deploy_stack"]);
    for (const t of tools.filter((t) => t.destructive)) {
      expect(t.requiresConfirmation).toBe(true);
      expect(t.inputSchema.properties?.confirm).toBeTruthy();
    }
  });

  it("list_projects returns registered projects with their stacks", async () => {
    const { project } = await seedStack("media");
    const out = await registry.invoke("list_projects", {}, ctx());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const projects = (out.output as { projects: { id: string; name: string; stacks: { name: string }[] }[] }).projects;
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ id: project.id, name: "media" });
    expect(projects[0].stacks).toHaveLength(1);
  });

  it("get_project resolves a slug and 404s an unknown one", async () => {
    const { project } = await seedStack("media");
    const out = await registry.invoke("get_project", { slug: project.slug }, ctx());
    expect(out.ok).toBe(true);
    if (out.ok) {
      const detail = out.output as { project: { slug: string }; stacks: unknown[] };
      expect(detail.project.slug).toBe(project.slug);
      expect(detail.stacks).toHaveLength(1);
    }
    const missing = await registry.invoke("get_project", { slug: "nope" }, ctx());
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("not found");
  });

  it("deploy_stack requires confirmation, then enqueues a deployment", async () => {
    const { stack } = await seedStack();
    const refused = await registry.invoke("deploy_stack", { stackId: stack.id, action: "up" }, ctx());
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toContain("requires confirmation");
    expect(await db.select().from(deployments)).toHaveLength(0);

    const dry = await registry.invoke("deploy_stack", { stackId: stack.id, action: "up" }, ctx({ dryRun: true }));
    expect(dry.ok).toBe(true);
    if (dry.ok) {
      const out = dry.output as { dryRun: boolean; wouldEnqueue: { stackId: string; action: string } };
      expect(out.dryRun).toBe(true);
      expect(out.wouldEnqueue).toMatchObject({ stackId: stack.id, action: "up" });
    }
    expect(await db.select().from(deployments)).toHaveLength(0);

    const ok = await registry.invoke(
      "deploy_stack",
      { stackId: stack.id, action: "up" },
      ctx({ confirmed: true }),
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      const out = ok.output as { deployment: { id: string; status: string; action?: string } };
      expect(out.deployment.id).toBeTruthy();
      const rows = await db.select().from(deployments).where(eq(deployments.id, out.deployment.id));
      expect(rows).toHaveLength(1);
      expect(rows[0].stackId).toBe(stack.id);
    }
  });

  it("deploy_stack validates its input", async () => {
    const { stack } = await seedStack();
    const bad = await registry.invoke(
      "deploy_stack",
      { stackId: stack.id, action: "explode" },
      ctx({ confirmed: true }),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("action");
    const missing = await registry.invoke("deploy_stack", { action: "up" }, ctx({ confirmed: true }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("stackId");
  });

  it("cancel_deployment is gated and reports finished deployments", async () => {
    const { stack } = await seedStack();
    const refused = await registry.invoke("cancel_deployment", { deploymentId: "x" }, ctx());
    expect(refused.ok).toBe(false);

    const missing = await registry.invoke("cancel_deployment", { deploymentId: "nope" }, ctx({ confirmed: true }));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("not found");

    // Enqueue then cancel — the mock runner may complete instantly, so accept
    // either a cancelled row or a 409 for an already-finished deployment.
    const enq = await registry.invoke("deploy_stack", { stackId: stack.id, action: "up" }, ctx({ confirmed: true }));
    expect(enq.ok).toBe(true);
    if (!enq.ok) return;
    const deploymentId = (enq.output as { deployment: { id: string } }).deployment.id;
    const res = await registry.invoke("cancel_deployment", { deploymentId }, ctx({ confirmed: true }));
    if (res.ok) {
      expect((res.output as { deployment: { status: string } }).deployment.status).toBe("cancelled");
    } else {
      expect(res.error).toContain("finished");
    }
  });

  it("debloat_scan returns a plan; debloat_cleanup validates categories and is gated", async () => {
    const scan = await registry.invoke("debloat_scan", {}, ctx());
    expect(scan.ok).toBe(true);
    if (scan.ok) {
      const plan = scan.output as { totalBytes: number; categories: Record<string, { items: unknown[] }> };
      expect(plan.categories).toHaveProperty("danglingImages");
      expect(plan.categories).toHaveProperty("buildCache");
    }

    const gated = await registry.invoke("debloat_cleanup", { categories: ["danglingImages"] }, ctx());
    expect(gated.ok).toBe(false);
    if (!gated.ok) expect(gated.error).toContain("requires confirmation");

    const badCat = await registry.invoke(
      "debloat_cleanup",
      { categories: ["everything"] },
      ctx({ confirmed: true }),
    );
    expect(badCat.ok).toBe(false);
    if (!badCat.ok) expect(badCat.error).toContain("Unknown category");

    const nothing = await registry.invoke("debloat_cleanup", {}, ctx({ confirmed: true }));
    expect(nothing.ok).toBe(false);
    if (!nothing.ok) expect(nothing.error).toContain("categories");
  });

  it("list_backups / create_backup honour the confirmation gate", async () => {
    const { stack } = await seedStack();
    const list = await registry.invoke("list_backups", { stackId: stack.id }, ctx());
    expect(list.ok).toBe(true);
    if (list.ok) expect((list.output as { backups: unknown[] }).backups).toEqual([]);

    const gated = await registry.invoke("create_backup", { stackId: stack.id }, ctx());
    expect(gated.ok).toBe(false);
    if (!gated.ok) expect(gated.error).toContain("requires confirmation");

    const badStack = await registry.invoke("list_backups", { stackId: "nope" }, ctx());
    expect(badStack.ok).toBe(false);
    if (!badStack.ok) expect(badStack.error).toContain("not found");
  });

  it("list_domains returns all domains, scoped by projectId when given", async () => {
    const { project, stack } = await seedStack();
    const now = new Date();
    await db.insert(domains).values({
      id: "d1",
      stackId: stack.id,
      service: "web",
      containerPort: 80,
      hostname: "web.example.com",
      provider: "port",
      hostPort: 8080,
      path: null,
      integrationId: null,
      status: "active",
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    const all = await registry.invoke("list_domains", {}, ctx());
    expect(all.ok).toBe(true);
    if (all.ok) {
      const ds = (all.output as { domains: { id: string; projectId: string | null; stackName: string | null }[] }).domains;
      expect(ds).toHaveLength(1);
      expect(ds[0]).toMatchObject({ id: "d1", projectId: project.id, stackName: "main", hostPort: 8080 });
    }
    const scoped = await registry.invoke("list_domains", { projectId: project.slug }, ctx());
    expect(scoped.ok).toBe(true);
    if (scoped.ok) expect((scoped.output as { domains: unknown[] }).domains).toHaveLength(1);
    const other = await registry.invoke("list_domains", { projectId: "nothing" }, ctx());
    expect(other.ok).toBe(false);
  });

  it("reports unknown tools and malformed input", async () => {
    const unknown = await registry.invoke("definitely_not_a_tool", {}, ctx());
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain("Unknown tool");

    const badInput = await registry.invoke("get_project", "a-string-not-an-object", ctx());
    expect(badInput.ok).toBe(false);
    if (!badInput.ok) expect(badInput.error).toContain("object");
  });
});
