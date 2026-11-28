import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import { DEMO_ACCOUNT_ID, getDemoCloudflare, resetDemoCloudflareForTests, tunnelDnsTarget } from "@/lib/cloudflare";
import {
  cloudflareStatus,
  createZoneRecord,
  deleteZoneRecord,
  listCloudflareTunnels,
  listCloudflareZones,
  listZoneRecords,
  type CloudflareModuleDeps,
} from "@/lib/cloudflare/service";
import { createTestDb, type Db } from "@/lib/db/client";
import { integrations, type Integration } from "@/lib/db/schema";
import { enqueueDeployment, resetDeployEngineForTests, waitForDeployment } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { createDomain } from "@/lib/domains/service";
import { encryptSecret } from "@/lib/secrets";
import { createProjectWithStack } from "@/lib/stacks/service";

/**
 * Cloudflare module service tests (src/lib/cloudflare/service.ts): status,
 * zones, tunnels (with Home-domain correlation) and the DNS record editor —
 * all against the test SQLite database and the deterministic demo Cloudflare.
 */

let db: Db;
let dir: string;
let docker: MockDockerClient;

const OLD_KEY = process.env.HOME_SECRET_KEY;

beforeAll(() => {
  process.env.HOME_SECRET_KEY = randomBytes(32).toString("base64");
});

afterAll(() => {
  if (OLD_KEY === undefined) delete process.env.HOME_SECRET_KEY;
  else process.env.HOME_SECRET_KEY = OLD_KEY;
});

beforeEach(() => {
  resetDeployEngineForTests();
  resetDemoCloudflareForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-cf-module-test-"));
  docker = createMockDocker({ dataDir: dir });
});

const deps = (): CloudflareModuleDeps => ({ db, cloudflare: () => getDemoCloudflare() });

async function addIntegration(partial: Partial<Integration> & Pick<Integration, "kind" | "name">): Promise<Integration> {
  const now = new Date();
  const row: Integration = {
    id: randomUUID(),
    baseUrl: null,
    secretEnc: null,
    account: null,
    scopes: null,
    status: "ok",
    lastCheckedAt: now,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
  await db.insert(integrations).values(row);
  return row;
}

const cf = () =>
  addIntegration({
    kind: "cloudflare",
    name: "Cloudflare",
    secretEnc: encryptSecret("demo_cf_token"),
    account: { accountId: DEMO_ACCOUNT_ID, name: "Demo account" },
  });

const COMPOSE = `services:
  app:
    image: ghcr.io/acme/app:1.0
`;

async function makeStack() {
  return createProjectWithStack(
    { name: "Media", stack: { source: "inline", compose: COMPOSE } },
    { db, dataDir: dir, docker, runner: new MockComposeRunner({ docker, stepDelayMs: 0 }) },
  );
}

describe("status + zones", () => {
  it("reports a connected integration with its zone count, and a broken one as error", async () => {
    await cf();
    await addIntegration({
      kind: "cloudflare",
      name: "Cloudflare broken",
      secretEnc: null,
      account: { accountId: "other" },
    });

    const { integrations: list } = await cloudflareStatus(deps());
    expect(list).toHaveLength(2);
    const [good, bad] = list;
    expect(good).toMatchObject({
      name: "Cloudflare",
      state: "connected",
      zones: 2,
      accountLabel: "Demo account",
      accountId: DEMO_ACCOUNT_ID,
      error: null,
    });
    expect(bad).toMatchObject({ name: "Cloudflare broken", state: "error", zones: null });
    expect(bad.error).toBeTruthy();

    const { zones } = await listCloudflareZones(deps());
    expect(zones.map((z) => z.name)).toEqual(["demo.example", "internal.example"]);
    expect(zones.every((z) => z.integrationId === good.id && z.integrationName === "Cloudflare")).toBe(true);
    expect(zones.every((z) => z.paused === false)).toBe(true);
  });
});

describe("dns records", () => {
  it("creates, updates and deletes records; managed-by-Home records are protected", async () => {
    const integ = await cf();
    const zoneId = "zone-demo";

    // Empty zone → empty list.
    expect((await listZoneRecords(zoneId, integ.id, deps())).records).toEqual([]);

    // Create an A record.
    const made = await createZoneRecord(
      zoneId,
      { type: "a", name: "app.demo.example", content: "192.0.2.10", ttl: 300, proxied: false },
      deps(),
    );
    expect(made.created).toBe(true);
    expect(made.record).toMatchObject({
      type: "A",
      name: "app.demo.example",
      content: "192.0.2.10",
      ttl: 300,
      proxied: false,
      managed: false,
    });

    // Same type+name updates in place.
    const updated = await createZoneRecord(
      zoneId,
      { type: "A", name: "app.demo.example", content: "192.0.2.20", ttl: 300 },
      deps(),
    );
    expect(updated.created).toBe(false);
    expect(updated.record.id).toBe(made.record.id);
    expect(updated.record.content).toBe("192.0.2.20");

    const records = (await listZoneRecords(zoneId, integ.id, deps())).records;
    expect(records).toHaveLength(1);

    // A managed record (the domains engine's tunnel CNAME) can't be deleted.
    const demo = getDemoCloudflare();
    await demo.upsertDnsRecord(zoneId, "photos.demo.example", tunnelDnsTarget("t-1"));
    const managed = (await listZoneRecords(zoneId, integ.id, deps())).records.find((r) => r.name === "photos.demo.example")!;
    expect(managed.managed).toBe(true);
    await expect(deleteZoneRecord(zoneId, managed.id, integ.id, deps())).rejects.toMatchObject({
      status: 400,
      code: "managed_record",
    });

    // Unknown id → 404.
    await expect(deleteZoneRecord(zoneId, "nope", integ.id, deps())).rejects.toMatchObject({ status: 404 });

    // The user-made record deletes fine.
    await deleteZoneRecord(zoneId, made.record.id, integ.id, deps());
    const rest = (await listZoneRecords(zoneId, integ.id, deps())).records;
    expect(rest.map((r) => r.name)).toEqual(["photos.demo.example"]);
  });

  it("resolves a zone's owner without an explicit integration, and 404s for foreign zones", async () => {
    await cf();
    // No integrationId → scan finds the owner.
    const { records } = await listZoneRecords("zone-internal", null, deps());
    expect(records).toEqual([]);
    await expect(listZoneRecords("zone-elsewhere", null, deps())).rejects.toMatchObject({
      status: 404,
      code: "zone_not_found",
    });
    // A non-cloudflare or missing integration id → 404.
    await expect(listZoneRecords("zone-demo", randomUUID(), deps())).rejects.toMatchObject({ status: 404 });
  });
});

describe("tunnels", () => {
  it("lists the tunnel once a Cloudflare domain exists and links the Home domain", async () => {
    const { project, stack } = await makeStack();
    await cf();

    // Nothing yet — the tunnel is created by the first domain.
    expect((await listCloudflareTunnels(deps())).tunnels).toEqual([]);

    // Deploy the stack (compose network must exist for the connector), then add the domain.
    const d = await enqueueDeployment(
      { stackId: stack.id, trigger: "create" },
      { db, dataDir: dir, docker, runner: new MockComposeRunner({ docker, stepDelayMs: 0 }) },
    );
    await waitForDeployment(d.id, { db });
    await createDomain(
      project.id,
      { stackId: stack.id, service: "app", containerPort: 80, provider: "cloudflare", hostname: "photos.demo.example" },
      { db, dataDir: dir, docker, cloudflare: () => getDemoCloudflare(), tailscale: () => null },
    );

    const { tunnels } = await listCloudflareTunnels(deps());
    expect(tunnels).toHaveLength(1);
    const t = tunnels[0];
    expect(t).toMatchObject({
      name: "home",
      status: "healthy",
      connections: 2,
      managedByHome: true,
    });
    expect(t.domains).toHaveLength(1);
    expect(t.domains[0]).toMatchObject({
      hostname: "photos.demo.example",
      status: "active",
      projectSlug: project.slug,
      projectName: "Media",
    });
  });
});
