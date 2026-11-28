import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import type { ComposeRunner } from "@/lib/compose/runner";
import { createTestDb, type Db } from "@/lib/db/client";
import {
  notificationChannels,
  notificationEvents,
  projects,
  type NotificationKind,
} from "@/lib/db/schema";
import { enqueueDeployment, resetDeployEngineForTests, waitForDeployment } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { ServiceError } from "@/lib/errors";
import {
  channelTarget,
  createChannel,
  deleteChannel,
  listChannels,
  listEvents,
  markRead,
  notify,
  sendChannelTest,
  toChannelView,
  unreadCount,
  updateChannel,
} from "@/lib/notifications/service";
import { createStack } from "@/lib/stacks/service";

let db: Db;

beforeEach(() => {
  db = createTestDb();
});

/** fetch double: records calls, answers 200 unless scripted otherwise. */
function fakeFetch(handler?: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler ? handler(url, init ?? {}) : new Response("ok", { status: 200 });
  };
  return { calls, impl };
}

async function channelRow(id: string) {
  return (await db.select().from(notificationChannels).where(eq(notificationChannels.id, id)).limit(1))[0];
}

describe("channel CRUD", () => {
  it("creates a channel, encrypts the URL and only exposes a hint", async () => {
    const view = await createChannel(
      { kind: "webhook", name: "Ops hook", url: "https://hooks.example.com/x?token=abc1234" },
      { db },
    );
    const row = await channelRow(view.id);
    expect(row.config?.urlEnc).toMatch(/^v1:/);
    expect(row.config?.urlEnc).not.toContain("abc1234");
    expect(view.target).toBe("…1234");
    expect(view.enabled).toBe(true);
    expect(view.lastStatus).toBeNull();

    // Views + the target helper never leak the URL.
    expect(toChannelView(row).target).toBe("…1234");
    expect(JSON.stringify(view)).not.toContain("hooks.example.com");
    expect(channelTarget(row)).toBe("…1234");
  });

  it("ntfy channels keep server/topic visible and encrypt only the token", async () => {
    const view = await createChannel(
      { kind: "ntfy", name: "ntfy", baseUrl: "https://ntfy.sh/", topic: "home-alerts", token: "tk_secret99" },
      { db },
    );
    const row = await channelRow(view.id);
    expect(row.config?.baseUrl).toBe("https://ntfy.sh"); // trailing slash stripped
    expect(row.config?.topic).toBe("home-alerts");
    expect(row.config?.tokenEnc).toMatch(/^v1:/);
    expect(view.target).toBe("https://ntfy.sh/home-alerts");
    expect(view.hasSecret).toBe(true);
  });

  it("validates input and rejects kind-specific fields on update", async () => {
    await expect(createChannel({ kind: "ntfy", name: "x", baseUrl: "notaurl", topic: "t" }, { db })).rejects.toThrow();
    const ch = await createChannel({ kind: "discord", name: "d", url: "https://discord.com/api/webhooks/1/xyz9" }, { db });
    await expect(updateChannel(ch.id, { topic: "nope" }, { db })).rejects.toThrow(ServiceError);
    const updated = await updateChannel(ch.id, { name: "Alerts", enabled: false }, { db });
    expect(updated).toMatchObject({ name: "Alerts", enabled: false });
    await updateChannel(ch.id, { url: "https://discord.com/api/webhooks/2/new99" }, { db });
    expect((await channelRow(ch.id)).config?.urlEnc).not.toContain("xyz9");
    await deleteChannel(ch.id, { db });
    expect(await listChannels(db)).toHaveLength(0);
  });
});

describe("dispatch", () => {
  it("webhook channels get {kind,title,body,target,at} JSON and land lastStatus=ok", async () => {
    const { calls, impl } = fakeFetch();
    const ch = await createChannel({ kind: "webhook", name: "h", url: "https://hooks.example.com/a?k=zzz999" }, { db });
    const { event, dispatched } = await notify(
      db,
      "deployment.success",
      "Deployed media",
      { body: "Containers are up", target: "media", href: "/projects/media/deployments" },
      { fetch: impl },
    );
    await dispatched;

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://hooks.example.com/a?k=zzz999");
    expect(calls[0].init.method).toBe("POST");
    const payload = JSON.parse(String(calls[0].init.body));
    expect(payload).toMatchObject({
      kind: "deployment.success",
      title: "Deployed media",
      body: "Containers are up",
      target: "media",
    });
    expect(payload.at).toMatch(/^\d{4}-/);

    const fresh = await channelRow(ch.id);
    expect(fresh.lastStatus).toBe("ok");
    const saved = (await db.select().from(notificationEvents).where(eq(notificationEvents.id, event.id)))[0];
    expect(saved.dispatched).toBe(true);
    expect(saved.href).toBe("/projects/media/deployments");
  });

  it("discord channels get a colored embed (green success, red failure)", async () => {
    const { calls, impl } = fakeFetch();
    await createChannel({ kind: "discord", name: "d", url: "https://discord.com/api/webhooks/1/abc" }, { db });
    const ok = await notify(db, "backup.success", "Backed up media", { body: "2.1 GB" }, { fetch: impl });
    await ok.dispatched;
    const fail = await notify(db, "backup.failed", "Backup of media failed", { body: "disk full" }, { fetch: impl });
    await fail.dispatched;

    const okEmbed = JSON.parse(String(calls[0].init.body)).embeds[0];
    const failEmbed = JSON.parse(String(calls[1].init.body)).embeds[0];
    expect(okEmbed).toMatchObject({ title: "Backed up media", description: "2.1 GB", color: 0x22c55e });
    expect(failEmbed.color).toBe(0xef4444);
  });

  it("ntfy posts to <baseUrl>/<topic> with Title header and Bearer token", async () => {
    const { calls, impl } = fakeFetch();
    await createChannel(
      { kind: "ntfy", name: "n", baseUrl: "https://ntfy.example.com", topic: "home", token: "tk_abc" },
      { db },
    );
    const { dispatched } = await notify(db, "domain.error", "Domain media.example.com has a problem", { body: "NXDOMAIN" }, { fetch: impl });
    await dispatched;
    expect(calls[0].url).toBe("https://ntfy.example.com/home");
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("Title")).toBe("Domain media.example.com has a problem");
    expect(headers.get("Authorization")).toBe("Bearer tk_abc");
    expect(String(calls[0].init.body)).toBe("NXDOMAIN");
  });

  it("a failing channel lands its error on the row but the event still records", async () => {
    const { impl } = fakeFetch(() => new Response("nope", { status: 500 }));
    const ch = await createChannel({ kind: "webhook", name: "h", url: "https://dead.example.com/hook42" }, { db });
    const { event, dispatched } = await notify(db, "info", "Hello", {}, { fetch: impl });
    await dispatched;
    const fresh = await channelRow(ch.id);
    expect(fresh.lastStatus).toBe("error");
    expect(fresh.lastError).toContain("500");
    const saved = (await db.select().from(notificationEvents).where(eq(notificationEvents.id, event.id)))[0];
    expect(saved.dispatched).toBe(true);
  });

  it("disabled channels are skipped", async () => {
    const { calls, impl } = fakeFetch();
    const ch = await createChannel({ kind: "webhook", name: "h", url: "https://h.example.com/x" }, { db });
    await updateChannel(ch.id, { enabled: false }, { db });
    const { dispatched } = await notify(db, "info", "Quiet", {}, { fetch: impl });
    await dispatched;
    expect(calls).toHaveLength(0);
  });
});

describe("events feed", () => {
  it("unreadCount / markRead / listEvents with a before cursor", async () => {
    for (const [i, title] of ["one", "two", "three"].entries()) {
      const { event } = await notify(db, "info", title, {}, { fetch: fakeFetch().impl });
      // Force distinct created_at so the ordering/cursor is deterministic.
      await db.update(notificationEvents).set({ createdAt: new Date(2024, 0, i + 1) }).where(eq(notificationEvents.id, event.id));
    }
    expect(await unreadCount(db)).toBe(3);

    const page = await listEvents({ limit: 2 }, db);
    expect(page.map((e) => e.title)).toEqual(["three", "two"]);
    const older = await listEvents({ before: page[1].createdAt }, db);
    expect(older.map((e) => e.title)).toEqual(["one"]);

    expect(await markRead({ ids: [page[0].id] }, db)).toBe(1);
    expect(await unreadCount(db)).toBe(2);
    expect(await markRead({ all: true }, db)).toBe(2);
    expect(await unreadCount(db)).toBe(0);
  });

  it("sendChannelTest returns 502 on delivery failure and records lastStatus", async () => {
    const { impl } = fakeFetch(() => new Response("bad", { status: 403 }));
    const ch = await createChannel({ kind: "webhook", name: "h", url: "https://h.example.com/x" }, { db });
    await expect(sendChannelTest(ch.id, { db, fetch: impl })).rejects.toThrow(
      expect.objectContaining({ status: 502 }),
    );
    const fresh = await channelRow(ch.id);
    expect(fresh.lastStatus).toBe("error");
    expect(fresh.lastError).toContain("403");
  });
});

describe("engine wiring", () => {
  let dir: string;
  let docker: MockDockerClient;
  let runner: ComposeRunner;

  beforeEach(() => {
    resetDeployEngineForTests();
    dir = mkdtempSync(path.join(tmpdir(), "home-notify-"));
    docker = createMockDocker({ dataDir: dir });
    runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
  });

  async function seedProject(slug: string) {
    const now = new Date();
    const id = `p-${slug}`;
    await db.insert(projects).values({ id, name: slug, slug, kind: "folder", createdAt: now, updatedAt: now });
    return id;
  }

  async function lastEvent(kind: NotificationKind, timeoutMs = 3_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const rows = await db.select().from(notificationEvents).where(eq(notificationEvents.kind, kind));
      if (rows.length > 0) return rows[rows.length - 1];
      await new Promise((r) => setTimeout(r, 20));
    }
    return null;
  }

  it("a finished deploy records deployment.success with the stack as target", async () => {
    const projectId = await seedProject("web");
    const stack = await createStack(
      projectId,
      { source: "inline", compose: "services:\n  web:\n    image: nginx:1.27\n" },
      { db, dataDir: dir, docker },
    );
    const d = await waitForDeployment(
      (await enqueueDeployment({ stackId: stack.id, trigger: "manual", action: "up" }, { db, runner, dataDir: dir })).id,
    );
    expect(d.status).toBe("success");
    const event = await lastEvent("deployment.success");
    expect(event).not.toBeNull();
    expect(event!.title).toBe(`Deployed ${stack.name}`);
    expect(event!.target).toBe(stack.name);
    expect(event!.href).toBe("/projects/web/deployments");
  });

  it("a failed deploy records deployment.failed with the error body", async () => {
    const projectId = await seedProject("bad");
    const stack = await createStack(
      projectId,
      { source: "inline", compose: "services:\n  web:\n    image: nginx\n    ports: ['8123:80']\n" },
      { db, dataDir: dir, docker },
    );
    // Occupy the port, then deploy → the run fails with port_in_use.
    await waitForDeployment(
      (await enqueueDeployment({ stackId: stack.id, trigger: "create" }, { db, runner, dataDir: dir })).id,
    );
    const projectId2 = await seedProject("bad2");
    const stack2 = await createStack(
      projectId2,
      { source: "inline", compose: "services:\n  web:\n    image: caddy\n    ports: ['8123:80']\n" },
      { db, dataDir: dir, docker },
    );
    const d = await waitForDeployment(
      (await enqueueDeployment({ stackId: stack2.id, trigger: "manual", action: "up" }, { db, runner, dataDir: dir })).id,
    );
    expect(d.status).toBe("failed");
    const event = await lastEvent("deployment.failed");
    expect(event).not.toBeNull();
    expect(event!.target).toBe(stack2.name);
    expect(event!.body).toMatch(/Port 8123/);
    expect(event!.href).toBe("/projects/bad2/deployments");
  });
});
