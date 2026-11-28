import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import type { ComposeRunner } from "@/lib/compose/runner";
import { createTestDb, type Db } from "@/lib/db/client";
import { deployments, projects, stacks } from "@/lib/db/schema";
import {
  cancelDeployment,
  defaultSteps,
  enqueueDeployment,
  INTERRUPTED_MESSAGE,
  parseDeploymentError,
  readDeploymentLog,
  recoverInterruptedDeployments,
  resetDeployEngineForTests,
  waitForDeployment,
  type DeployStep,
} from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { createStack } from "@/lib/stacks/service";

let db: Db;
let dir: string;
let docker: MockDockerClient;
let runner: ComposeRunner;

async function seedProject(slug: string) {
  const now = new Date();
  const id = `p-${slug}`;
  await db.insert(projects).values({ id, name: slug, slug, kind: "folder", createdAt: now, updatedAt: now });
  return id;
}

beforeEach(() => {
  resetDeployEngineForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-deploy-"));
  docker = createMockDocker({ dataDir: dir });
  runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
});

const deps = () => ({ db, runner, dataDir: dir });

async function inlineStack(slug: string, compose = "services:\n  web:\n    image: nginx:1.27\n    ports: ['8081:80']\n") {
  const projectId = await seedProject(slug);
  return createStack(projectId, { source: "inline", compose }, { db, dataDir: dir, docker });
}

describe("deploy engine", () => {
  it("runs validate → pull → up for managed stacks and logs with timestamps", async () => {
    const stack = await inlineStack("web");
    expect(defaultSteps(stack, "deploy").map((s) => s.name)).toEqual(["Validate compose file", "Pull images", "Start containers"]);
    expect(defaultSteps({ managed: false, source: "local" }, "deploy").map((s) => s.name)).toEqual(["Start containers"]);

    const queued = await enqueueDeployment({ stackId: stack.id, trigger: "create" }, deps());
    expect(queued.status).toBe("queued");
    const done = await waitForDeployment(queued.id);
    expect(done.status).toBe("success");
    expect(done.summary).toBe("Containers are up");
    expect(done.finishedAt).toBeInstanceOf(Date);
    expect(docker.composeProjectContainers(stack.composeProject).map((c) => c.state)).toEqual(["running"]);

    const raw = readFileSync(path.join(dir, "deployments", `${queued.id}.log`), "utf8");
    expect(raw.split("\n")[0]).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\tsystem\tQueued deploy/);
    expect(raw).toMatch(/==> \[1\/3\] Validate compose file/);
    expect(raw).toMatch(/Pull complete/);
    expect(raw).toMatch(/Deployment finished successfully/);

    // Incremental tail.
    const first = await readDeploymentLog(queued.id, { offset: 0 }, { db });
    expect(first.lines.length).toBeGreaterThan(5);
    expect(first.done).toBe(true);
    expect(first.lines[0]).toMatchObject({ stream: "system", text: expect.stringMatching(/^Queued/) });
    const again = await readDeploymentLog(queued.id, { offset: first.nextOffset }, { db });
    expect(again).toEqual({ lines: [], nextOffset: first.nextOffset, done: true });
  });

  it("fails with a structured error and hint", async () => {
    const a = await inlineStack("a", "services:\n  web:\n    image: nginx\n    ports: ['8090:80']\n");
    const b = await inlineStack("b", "services:\n  web:\n    image: caddy\n    ports: ['8090:80']\n");
    await waitForDeployment((await enqueueDeployment({ stackId: a.id, trigger: "create" }, deps())).id);
    const failed = await waitForDeployment((await enqueueDeployment({ stackId: b.id, trigger: "create" }, deps())).id);
    expect(failed.status).toBe("failed");
    const err = parseDeploymentError(failed.error)!;
    expect(err).toMatchObject({ code: "port_in_use", message: "Port 8090 is already in use on the host." });
    expect(err.hint).toMatch(/8090/);
    const log = await readDeploymentLog(failed.id, {}, { db });
    expect(log.lines.some((l) => l.stream === "stderr" && l.text.startsWith("Error: Port 8090"))).toBe(true);
    expect(log.lines.some((l) => l.text.startsWith("Hint:"))).toBe(true);
  });

  it("fails clearly when a stack has no compose file", async () => {
    const projectId = await seedProject("label");
    const stack = await createStack(projectId, { source: "local", composeProject: "only-a-label" }, { db, dataDir: dir, docker });
    const d = await waitForDeployment((await enqueueDeployment({ stackId: stack.id, trigger: "manual", action: "up" }, deps())).id);
    expect(d.status).toBe("failed");
    expect(parseDeploymentError(d.error)).toMatchObject({ code: "no_compose_file" });
  });

  it("serializes jobs per stack and caps concurrency at 2", async () => {
    const order: string[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    const gate = (label: string, ms: number): DeployStep => ({
      name: label,
      async run() {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        order.push(`start ${label}`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`end ${label}`);
        concurrent--;
      },
    });
    const s1 = await inlineStack("s1");
    const s2 = await inlineStack("s2", "services:\n  a:\n    image: x\n");
    const s3 = await inlineStack("s3", "services:\n  a:\n    image: y\n");
    const d1 = await enqueueDeployment({ stackId: s1.id, trigger: "manual", steps: [gate("1a", 30)] }, deps());
    const d2 = await enqueueDeployment({ stackId: s1.id, trigger: "manual", steps: [gate("1b", 5)] }, deps());
    const d3 = await enqueueDeployment({ stackId: s2.id, trigger: "manual", steps: [gate("2", 10)] }, deps());
    const d4 = await enqueueDeployment({ stackId: s3.id, trigger: "manual", steps: [gate("3", 5)] }, deps());
    const rows = await Promise.all([d1, d2, d3, d4].map((d) => waitForDeployment(d.id)));
    expect(rows.map((r) => r.status)).toEqual(["success", "success", "success", "success"]);
    expect(maxConcurrent).toBe(2);
    // Same stack never overlaps.
    expect(order.indexOf("start 1b")).toBeGreaterThan(order.indexOf("end 1a"));
    // s3 waited for a free slot.
    expect(order.indexOf("start 3")).toBeGreaterThan(order.indexOf("end 2"));
  });

  it("cancels queued and running jobs", async () => {
    const s = await inlineStack("c");
    const slow: DeployStep = {
      name: "slow",
      run: (ctx) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 5_000);
          ctx.signal.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        }),
    };
    const running = await enqueueDeployment({ stackId: s.id, trigger: "manual", steps: [slow] }, deps());
    const queued = await enqueueDeployment({ stackId: s.id, trigger: "manual", steps: [slow] }, deps());
    await new Promise((r) => setTimeout(r, 20));

    const q = await cancelDeployment(queued.id, { db });
    expect(q.status).toBe("cancelled");
    const r = await cancelDeployment(running.id, { db });
    expect(r.status).toBe("cancelled");
    expect(parseDeploymentError(r.error)?.code).toBe("cancelled");
    await expect(cancelDeployment(running.id, { db })).rejects.toMatchObject({ status: 409 });
    await expect(cancelDeployment("missing", { db })).rejects.toMatchObject({ status: 404 });
  });

  it("marks leftovers from a previous process as failed on startup", async () => {
    const s = await inlineStack("r");
    const now = new Date();
    await db.insert(deployments).values([
      { id: "old-running", stackId: s.id, status: "running", trigger: "manual", startedAt: now },
      { id: "old-queued", stackId: s.id, status: "queued", trigger: "git_push", startedAt: now },
      { id: "old-ok", stackId: s.id, status: "success", trigger: "manual", startedAt: now, finishedAt: now },
    ]);
    expect(await recoverInterruptedDeployments(db)).toBe(2);
    const rows = await db.select().from(deployments);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId["old-running"].status).toBe("failed");
    expect(parseDeploymentError(byId["old-running"].error)).toMatchObject({ code: "interrupted", message: INTERRUPTED_MESSAGE });
    expect(byId["old-queued"].status).toBe("failed");
    expect(byId["old-ok"].status).toBe("success");
    expect(await recoverInterruptedDeployments(db)).toBe(0);
  });

  it("supports down with volumes and restart actions", async () => {
    const s = await inlineStack("d", "services:\n  web:\n    image: nginx\n    volumes: [data:/d]\nvolumes:\n  data:\n");
    await waitForDeployment((await enqueueDeployment({ stackId: s.id, trigger: "create" }, deps())).id);
    expect((await docker.diskUsage()).volumes.map((v) => v.name)).toContain(`${s.composeProject}_data`);
    const r = await waitForDeployment((await enqueueDeployment({ stackId: s.id, trigger: "manual", action: "restart" }, deps())).id);
    expect(r).toMatchObject({ status: "success", summary: "Restarted" });
    const d = await waitForDeployment(
      (await enqueueDeployment({ stackId: s.id, trigger: "manual", action: "down", meta: { removeVolumes: true } }, deps())).id,
    );
    expect(d.status).toBe("success");
    expect(docker.composeProjectContainers(s.composeProject)).toEqual([]);
    expect((await docker.diskUsage()).volumes.map((v) => v.name)).not.toContain(`${s.composeProject}_data`);
    const [row] = await db.select().from(stacks).where(eq(stacks.id, s.id));
    expect(row).toBeDefined();
  });
});
