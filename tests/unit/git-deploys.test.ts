import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setComposeRunnerForTests } from "@/lib/compose";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { deployments, integrations, projects, stacks, type Stack } from "@/lib/db/schema";
import { enqueueDeployment, resetDeployEngineForTests, waitForDeployment } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { checkoutStackRepo } from "@/lib/git/checkout";
import { pollGitStacks, pollStack } from "@/lib/git/poller";
import {
  checkGitStackForUpdates,
  getGitSettings,
  listGitStacks,
  rotateWebhookSecret,
  updateGitSettings,
} from "@/lib/git/service";
import { handleGitWebhook, resetGitWebhookBucket, webhookUrlFor } from "@/lib/git/webhook";
import { hmacSha256Hex } from "@/lib/git/providers/shared";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { createStack } from "@/lib/stacks/service";

let db: Db;
let dir: string;
let docker: MockDockerClient;
let integrationId: string;

const saved = { key: process.env.HOME_SECRET_KEY, dir: process.env.HOME_DATA_DIR };
beforeAll(() => {
  process.env.HOME_SECRET_KEY = randomBytes(32).toString("base64");
  process.env.HOME_DATA_DIR = mkdtempSync(path.join(tmpdir(), "home-git-env-"));
});
afterAll(() => {
  if (saved.key === undefined) delete process.env.HOME_SECRET_KEY;
  else process.env.HOME_SECRET_KEY = saved.key;
  process.env.HOME_DATA_DIR = saved.dir;
  setComposeRunnerForTests(undefined);
});

beforeEach(async () => {
  resetDeployEngineForTests();
  resetGitWebhookBucket();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-git-stack-"));
  docker = createMockDocker({ dataDir: dir });
  setComposeRunnerForTests(new MockComposeRunner({ docker, stepDelayMs: 0 }));
  const now = new Date();
  integrationId = `int-${randomBytes(4).toString("hex")}`;
  // A `demo_*` token makes getGitProvider return the fixture-backed demo provider,
  // so checkout/poll/webhook exercise the real resolution path end to end.
  await db.insert(integrations).values({
    id: integrationId,
    kind: "github",
    name: "Demo Git",
    baseUrl: "https://git.demo",
    secretEnc: encryptSecret("demo_token"),
    status: "ok",
    createdAt: now,
    updatedAt: now,
  });
});

async function seedProject(slug = "web") {
  const now = new Date();
  const id = `p-${slug}-${randomBytes(3).toString("hex")}`;
  await db.insert(projects).values({ id, name: slug, slug: id, kind: "folder", createdAt: now, updatedAt: now });
  return id;
}

const deps = () => ({ db, dataDir: dir, docker });

async function gitStack(over: Record<string, unknown> = {}): Promise<Stack> {
  const projectId = await seedProject();
  return createStack(
    projectId,
    {
      source: "git",
      integrationId,
      repo: "demo/homelab-stack",
      branch: "main",
      composeFile: "compose.yaml",
      ...over,
    } as Parameters<typeof createStack>[1],
    deps(),
  );
}

describe("createStack source git", () => {
  it("clones the demo repo, writes the compose path and git config", async () => {
    const stack = await gitStack({ autoDeploy: false, pollIntervalMin: 15 });
    expect(stack.source).toBe("git");
    expect(stack.composePath).toBeTruthy();
    const compose = readFileSync(stack.composePath!, "utf8");
    expect(compose).toContain("traefik/whoami");
    expect(stack.git).toMatchObject({ repo: "demo/homelab-stack", branch: "main", composeFile: "compose.yaml", autoDeploy: false, pollIntervalMin: 15 });
    expect(stack.git!.lastCommitSha).toHaveLength(40);
    expect(decryptSecret(stack.git!.webhookSecretEnc!)).toHaveLength(64);
    // .env was written next to the compose file inside the checkout
    const env = readFileSync(path.join(path.dirname(stack.composePath!), ".env"), "utf8");
    expect(env).toBe("");
  });

  it("rejects an unknown repo, branch and compose file with field errors", async () => {
    await expect(gitStack({ repo: "demo/nope" })).rejects.toMatchObject({ status: 404 });
    await expect(gitStack({ branch: "nope" })).rejects.toMatchObject({ status: 400, field: "branch" });
    await expect(gitStack({ composeFile: "missing.yaml" })).rejects.toMatchObject({ status: 400, field: "composeFile" });
  });
});

describe("checkoutStackRepo", () => {
  it("materialises fixture files and preserves .env across checkouts", async () => {
    const stackDir = path.join(dir, "stack-a");
    const opts = {
      stackDir,
      composeFile: "compose.yaml",
      cloneUrl: "https://git.demo/demo/homelab-stack.git",
      branch: "main",
      token: null,
      kind: "github" as const,
      repoFullName: "demo/homelab-stack",
      demo: true,
    };
    const first = await checkoutStackRepo(opts);
    const envPath = path.join(path.dirname(first.composePath), ".env");
    writeFileSync(envPath, "SECRET=1\n");
    const second = await checkoutStackRepo(opts);
    expect(second.sha).toBe(first.sha);
    expect(readFileSync(envPath, "utf8")).toBe("SECRET=1\n");
  });

  it("404s on a missing branch", async () => {
    await expect(
      checkoutStackRepo({
        stackDir: path.join(dir, "stack-b"),
        composeFile: "compose.yaml",
        cloneUrl: "x",
        branch: "nope",
        token: null,
        kind: "github",
        repoFullName: "demo/homelab-stack",
        demo: true,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

const sign = (payload: string, secret: string) => `sha256=${hmacSha256Hex(secret, payload)}`;
const secretOf = (stack: Stack) => decryptSecret(stack.git!.webhookSecretEnc!);
const pushBody = (branch = "main", sha = "deadbeef".repeat(5)) =>
  JSON.stringify({ ref: `refs/heads/${branch}`, head_commit: { id: sha, message: "update stack\nwith details", author: { name: "A" } } });

describe("handleGitWebhook", () => {
  it("401s on a bad signature, 202s on another branch, deploys on a push", async () => {
    const stack = await gitStack();
    const secret = secretOf(stack);
    const payload = pushBody();

    expect(
      await handleGitWebhook(stack.id, { payload, headers: { event: "push", githubSignature: sign(payload, "wrong") } }, { db }),
    ).toMatchObject({ status: 401, code: "bad_signature" });

    const other = pushBody("dev");
    expect(
      await handleGitWebhook(stack.id, { payload: other, headers: { event: "push", githubSignature: sign(other, secret) } }, { db }),
    ).toMatchObject({ status: 202, ignored: true });

    const ok = await handleGitWebhook(stack.id, { payload, headers: { event: "push", githubSignature: sign(payload, secret) } }, { db });
    expect(ok).toMatchObject({ status: 200 });
    const depId = (ok as { deploymentId: string }).deploymentId;
    const done = await waitForDeployment(depId);
    expect(done.status).toBe("success");
    expect(done.trigger).toBe("git_push");
    // checkout step refreshed commitSha to the fixture head
    expect(done.commitSha).toHaveLength(40);
  });

  it("rate-limits a second valid push inside the window", async () => {
    const stack = await gitStack();
    const secret = secretOf(stack);
    const payload = pushBody();
    const headers = { event: "push", githubSignature: sign(payload, secret) };
    await handleGitWebhook(stack.id, { payload, headers }, { db });
    expect(await handleGitWebhook(stack.id, { payload, headers }, { db })).toMatchObject({ status: 429, code: "rate_limited" });
  });

  it("202s when autoDeploy is off and on non-push events", async () => {
    const stack = await gitStack({ autoDeploy: false });
    const secret = secretOf(stack);
    const payload = pushBody();
    const headers = { event: "push", githubSignature: sign(payload, secret) };
    expect(await handleGitWebhook(stack.id, { payload, headers }, { db })).toMatchObject({ status: 202 });
    const stack2 = await gitStack();
    const s2 = secretOf(stack2);
    expect(await handleGitWebhook(stack2.id, { payload, headers: { event: "issues", githubSignature: sign(payload, s2) } }, { db })).toMatchObject({ status: 202 });
  });
});

describe("pollStack / checkGitStackForUpdates", () => {
  it("deploys when the remote head moved, skips inside the interval", async () => {
    const stack = await gitStack({ pollIntervalMin: 5 });
    // Remote sha equals lastCommitSha → "unchanged", lastCheckedAt recorded.
    const t0 = new Date(Date.now() + 10 * 60_000);
    expect(await pollStack(stack, { db, now: () => t0 })).toBe("unchanged");
    const after = (await db.select().from(stacks).where(eq(stacks.id, stack.id)))[0];
    expect(after.git!.lastCheckedAt).toBe(t0.toISOString());
    expect(await pollStack(after, { db, now: () => new Date(t0.getTime() + 60_000) })).toBe("skipped");
  });

  it("enqueues a deployment when the head differs (check endpoint path)", async () => {
    const stack = await gitStack();
    await db.update(stacks).set({ git: { ...stack.git!, lastCommitSha: "0".repeat(40) } }).where(eq(stacks.id, stack.id));
    const res = await checkGitStackForUpdates(stack.id, { db });
    expect(res.changed).toBe(true);
    expect(res.deploymentId).toBeTruthy();
    const done = await waitForDeployment(res.deploymentId!);
    expect(done.status).toBe("success");
    expect(done.trigger).toBe("git_poll");
  });

  it("pollGitStacks deploys stale stacks and refreshes lastCommitSha", async () => {
    const stack = await gitStack({ pollIntervalMin: 1 });
    await db.update(stacks).set({ git: { ...stack.git!, lastCommitSha: "0".repeat(40) } }).where(eq(stacks.id, stack.id));
    const out = await pollGitStacks({ db, now: () => new Date(Date.now() + 2 * 60_000) });
    expect(out[stack.id]).toBe("deployed");
    const rows = await db.select().from(deployments).where(eq(deployments.stackId, stack.id));
    expect(rows).toHaveLength(1);
    const done = await waitForDeployment(rows[0].id);
    expect(done.status).toBe("success");
    const refreshed = (await db.select().from(stacks).where(eq(stacks.id, stack.id)))[0];
    expect(refreshed.git!.lastCommitSha).not.toBe("0".repeat(40));
  });
});

describe("listGitStacks", () => {
  it("joins stack → project → integration and the latest deployment, without secrets", async () => {
    const stack = await gitStack();
    const rows = await listGitStacks(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stackId: stack.id,
      stackSlug: stack.slug,
      name: "homelab-stack",
      projectName: "web",
      providerKind: "github",
      providerName: "Demo Git",
      repo: "demo/homelab-stack",
      branch: "main",
      composeFile: "compose.yaml",
      autoDeploy: true,
      lastCommitSha: stack.git!.lastCommitSha,
      latestDeployment: null,
    });
    expect(JSON.stringify(rows)).not.toContain("webhookSecretEnc");
    expect(JSON.stringify(rows)).not.toContain("demo_token");

    const dep = await enqueueDeployment({ stackId: stack.id, trigger: "manual", action: "deploy" }, { db });
    await waitForDeployment(dep.id);
    const [withDep] = await listGitStacks(db);
    expect(withDep.latestDeployment).toMatchObject({ id: dep.id, status: "success", trigger: "manual" });
  });
});

describe("git settings service", () => {
  it("exposes the view without the secret, rotates it, validates branch+file on update", async () => {
    const stack = await gitStack();
    const view = await getGitSettings(stack.id, db);
    expect(view.repo).toBe("demo/homelab-stack");
    expect(view.webhook.hasSecret).toBe(true);
    expect(view.webhook.secretHint).toMatch(/^…/);
    expect(webhookUrlFor(stack.id).path).toBe(`/api/webhooks/git/${stack.id}`);

    const rotated = await rotateWebhookSecret(stack.id, { db });
    expect(rotated.webhook.secretHint).not.toBe(view.webhook.secretHint);
    const fresh = (await db.select().from(stacks).where(eq(stacks.id, stack.id)))[0];
    expect(decryptSecret(fresh.git!.webhookSecretEnc!)).not.toBe(decryptSecret(stack.git!.webhookSecretEnc!));

    const updated = await updateGitSettings(stack.id, { branch: "dev", composeFile: "compose.yaml", pollIntervalMin: 15 }, { db });
    expect(updated.branch).toBe("dev");
    expect(updated.pollIntervalMin).toBe(15);
    await expect(updateGitSettings(stack.id, { composeFile: "nope.yaml" }, { db })).rejects.toMatchObject({ field: "composeFile" });
    await expect(updateGitSettings(stack.id, { branch: "missing" }, { db })).rejects.toMatchObject({ status: 400, field: "branch" });
  });
});
