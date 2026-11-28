import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import {
  DEMO_ACCOUNT_ID,
  getDemoCloudflare,
  resetDemoCloudflareForTests,
  tunnelDnsTarget,
} from "@/lib/cloudflare";
import { createTestDb, type Db } from "@/lib/db/client";
import { domains, integrations, type Integration } from "@/lib/db/schema";
import { enqueueDeployment, resetDeployEngineForTests, waitForDeployment } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import {
  checkDomain,
  cloudflaredName,
  createDomain,
  deleteDomain,
  domainProviderStatus,
  listProjectDomains,
  updateDomain,
  type DomainDeps,
} from "@/lib/domains/service";
import { encryptSecret } from "@/lib/secrets";
import { createProjectWithStack, createStack } from "@/lib/stacks/service";
import {
  findServeEntry,
  getDemoTailscale,
  isSocketIntegration,
  resetDemoTailscaleForTests,
  serveKey,
} from "@/lib/tailscale";

/**
 * Domains service integration tests (src/lib/domains/service.ts) against the
 * test SQLite database, the in-memory mock Docker client + compose runner,
 * and the deterministic demo Cloudflare/Tailscale fakes.
 */

let db: Db;
let dir: string;
let docker: MockDockerClient;

const OLD_KEY = process.env.HOME_SECRET_KEY;

beforeAll(() => {
  // encryptSecret needs a stable key; random per run is fine.
  process.env.HOME_SECRET_KEY = randomBytes(32).toString("base64");
});

afterAll(() => {
  if (OLD_KEY === undefined) delete process.env.HOME_SECRET_KEY;
  else process.env.HOME_SECRET_KEY = OLD_KEY;
});

beforeEach(() => {
  resetDeployEngineForTests();
  resetDemoCloudflareForTests();
  resetDemoTailscaleForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-domains-test-"));
  docker = createMockDocker({ dataDir: dir });
});

const deps = (): DomainDeps => ({
  db,
  dataDir: dir,
  docker,
  runner: new MockComposeRunner({ docker, stepDelayMs: 0 }),
  cloudflare: () => getDemoCloudflare(),
  // Mirror tailscaleClientFor's socket check, but always return the demo
  // client for socket-mode integrations.
  tailscale: (i) => (isSocketIntegration(i) ? getDemoTailscale() : null),
});

const COMPOSE = `services:
  app:
    image: ghcr.io/acme/app:1.0
    ports: ["8085:80", "8086:81"]
`;

async function makeStack() {
  return createProjectWithStack({ name: "Media", stack: { source: "inline", compose: COMPOSE } }, deps());
}

/** Deploy a stack's compose project so containers + the `_default` network exist. */
async function deploy(stackId: string) {
  const d = await enqueueDeployment({ stackId, trigger: "create" }, deps());
  const done = await waitForDeployment(d.id, { db });
  expect(done.status).toBe("success");
}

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

describe("host port domains", () => {
  it("activates an already-declared port immediately and republishes new ones via a redeploy", async () => {
    const { project, stack } = await makeStack();
    await deploy(stack.id);

    // Declared host port → no deployment, active right away.
    const immediate = await createDomain(
      project.id,
      { stackId: stack.id, service: "app", containerPort: 80, provider: "port", hostPort: 8085 },
      deps(),
    );
    expect(immediate.domain).toMatchObject({
      provider: "port",
      status: "active",
      hostPort: 8085,
      url: null,
      stackName: stack.name,
    });
    expect(immediate.deployment).toBeNull();

    // Same host port again → 409 port_in_use on hostPort.
    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 80, provider: "port", hostPort: 8085 },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 409, code: "port_in_use", field: "hostPort" });

    // A different port, republished on a new host port → pending until checked.
    const res = await createDomain(
      project.id,
      { stackId: stack.id, service: "app", containerPort: 81, provider: "port", hostPort: 9090 },
      deps(),
    );
    expect(res.domain.status).toBe("pending");
    expect(res.deployment).not.toBeNull();
    expect(readFileSync(stack.composePath!, "utf8")).toContain("9090:81");
    await waitForDeployment(res.deployment!.id, { db });

    // The publish redeploy resolves pending itself once the binding exists.
    expect((await db.select().from(domains).where(eq(domains.id, res.domain.id)))[0].status).toBe("active");

    const chk = await checkDomain(res.domain.id, deps());
    expect(chk.checks).toEqual({ published: true });
    expect(chk.domain.status).toBe("active");

    // Path is editable on port domains.
    const patched = await updateDomain(res.domain.id, { path: "/app" }, deps());
    expect(patched.domain.path).toBe("/app");

    // A second domain on the same container port can't publish a different
    // host port — compose keeps exactly one binding per container port.
    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 81, provider: "port", hostPort: 9999 },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 409, code: "container_port_in_use", field: "hostPort" });
    // Same host port on the same container port is a duplicate host port → 409.
    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 81, provider: "port", hostPort: 9090 },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 409, code: "port_in_use", field: "hostPort" });

    // Delete → row gone and the compose binding unpublishes.
    await deleteDomain(res.domain.id, deps());
    expect(await db.select().from(domains).where(eq(domains.id, res.domain.id))).toHaveLength(0);
    const compose = readFileSync(stack.composePath!, "utf8");
    expect(compose).not.toContain("9090:81");
    expect(compose).toContain("8085:80");
  });

  it("rejects a host port published by another stack's container", async () => {
    const { project, stack } = await makeStack();
    await deploy(stack.id);
    const other = await createStack(
      project.id,
      { source: "inline", name: "other", compose: `services:\n  web:\n    image: nginx\n    ports: ["9100:80"]\n` },
      deps(),
    );
    await deploy(other.id);

    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 80, provider: "port", hostPort: 9100 },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 409, code: "port_in_use", field: "hostPort" });
  });

  it("rejects republishing on a local (unmanaged) stack", async () => {
    const { project } = await makeStack();
    const localDir = path.join(dir, "ext-app");
    mkdirSync(localDir, { recursive: true });
    const file = path.join(localDir, "compose.yaml");
    writeFileSync(file, `services:\n  app:\n    image: nginx\n    ports: ["8085:80"]\n`, "utf8");
    const local = await createStack(project.id, { source: "local", composePath: file }, deps());
    expect(local.managed).toBe(false);

    await expect(
      createDomain(
        project.id,
        { stackId: local.id, service: "app", containerPort: 80, provider: "port", hostPort: 9090 },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 400, code: "unmanaged_stack" });
  });
});

describe("Cloudflare Tunnel domains", () => {
  it("creates tunnel + connector + DNS + ingress, reuses the tunnel, and cleans up", async () => {
    const { project, stack } = await makeStack();
    await deploy(stack.id);
    const integ = await addIntegration({
      kind: "cloudflare",
      name: "Cloudflare",
      secretEnc: encryptSecret("demo_cf_token"),
      account: { accountId: DEMO_ACCOUNT_ID, name: "Demo account" },
    });

    const res = await createDomain(
      project.id,
      { stackId: stack.id, service: "app", containerPort: 80, provider: "cloudflare", hostname: "photos.demo.example" },
      deps(),
    );
    expect(res.domain).toMatchObject({
      provider: "cloudflare",
      status: "active",
      hostname: "photos.demo.example",
      integrationId: integ.id,
      url: "https://photos.demo.example",
    });
    expect(res.deployment).toBeNull();

    // The tunnel id is persisted on the integration's account JSON.
    const [row] = await db.select().from(integrations).where(eq(integrations.id, integ.id));
    expect(row.account).toMatchObject({ tunnelId: "t-demo-0001", tunnelName: "home", accountId: DEMO_ACCOUNT_ID });

    const cf = getDemoCloudflare();
    expect(await cf.listDnsRecords("zone-demo", "photos.demo.example")).toEqual([
      expect.objectContaining({ type: "CNAME", content: tunnelDnsTarget("t-demo-0001"), proxied: true }),
    ]);
    const ingress = cf.state.tunnels.get("t-demo-0001")!.ingress;
    expect(ingress).toContainEqual({ hostname: "photos.demo.example", service: `http://${stack.composeProject}-app-1:80` });
    expect(ingress.at(-1)).toEqual({ service: "http_status:404" });
    expect((await docker.listContainers()).map((c) => c.name)).toContain(cloudflaredName("t-demo-0001"));

    // A second hostname reuses the same tunnel.
    const res2 = await createDomain(
      project.id,
      {
        stackId: stack.id,
        service: "app",
        containerPort: 81,
        provider: "cloudflare",
        hostname: "www.demo.example",
        path: "/api",
      },
      deps(),
    );
    expect(cf.state.tunnels.size).toBe(1);
    expect(cf.state.tunnels.get("t-demo-0001")!.ingress).toContainEqual({
      hostname: "www.demo.example",
      path: "/api",
      service: `http://${stack.composeProject}-app-1:81`,
    });

    // Duplicate hostname → 409 on hostname.
    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 80, provider: "cloudflare", hostname: "photos.demo.example" },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 409, code: "duplicate_hostname", field: "hostname" });

    // Unmatched zone → 404 on hostname.
    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 80, provider: "cloudflare", hostname: "app.other.tld" },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 404, code: "zone_not_found", field: "hostname" });

    // Check → DNS + ingress + connector all green.
    const chk = await checkDomain(res.domain.id, deps());
    expect(chk.domain.status).toBe("active");
    expect(chk.checks).toEqual({ dns: true, ingress: true, connector: true });

    // Path edits rebuild the ingress config.
    await updateDomain(res2.domain.id, { path: "/v2" }, deps());
    expect(cf.state.tunnels.get("t-demo-0001")!.ingress).toContainEqual({
      hostname: "www.demo.example",
      path: "/v2",
      service: `http://${stack.composeProject}-app-1:81`,
    });

    // Delete removes DNS + the ingress rule; the tunnel and its catch-all remain.
    await deleteDomain(res.domain.id, deps());
    expect(await cf.listDnsRecords("zone-demo", "photos.demo.example")).toHaveLength(0);
    const left = cf.state.tunnels.get("t-demo-0001")!.ingress;
    expect(left.some((r) => r.hostname === "photos.demo.example")).toBe(false);
    expect(left.at(-1)).toEqual({ service: "http_status:404" });
    expect(await db.select().from(domains).where(eq(domains.id, res.domain.id))).toHaveLength(0);
  });

  it("rejects a domain before the stack's compose network exists", async () => {
    const { project, stack } = await makeStack(); // never deployed
    await addIntegration({
      kind: "cloudflare",
      name: "Cloudflare",
      secretEnc: encryptSecret("demo_cf_token"),
      account: { accountId: DEMO_ACCOUNT_ID },
    });

    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 80, provider: "cloudflare", hostname: "app.demo.example" },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 409, code: "network_missing" });
  });
});

describe("Tailscale Serve domains", () => {
  it("writes serve entries, reports funnel, checks and cleans up", async () => {
    const { project, stack } = await makeStack();
    await deploy(stack.id);
    const integ = await addIntegration({
      kind: "tailscale",
      name: "Tailscale",
      secretEnc: null,
      account: { dnsName: "home.demo.ts.net", tailnet: "demo.ts.net" },
    });

    const res = await createDomain(
      project.id,
      { stackId: stack.id, service: "app", containerPort: 80, provider: "tailscale", path: "/app" },
      deps(),
    );
    expect(res.domain).toMatchObject({
      provider: "tailscale",
      hostname: "home.demo.ts.net",
      hostPort: 8085,
      status: "active",
      url: "https://home.demo.ts.net/app",
      funnel: false,
      integrationId: integ.id,
    });
    expect(res.deployment).toBeNull(); // declared host port reused

    const ts = getDemoTailscale();
    expect(findServeEntry(ts.state.config, serveKey("home.demo.ts.net"), "/app")).toMatchObject({
      proxy: "http://127.0.0.1:8085",
      funnel: false,
    });

    // A funnel-enabled entry on another path.
    const pub = await createDomain(
      project.id,
      { stackId: stack.id, service: "app", containerPort: 81, provider: "tailscale", path: "/pub", funnel: true },
      deps(),
    );
    expect(pub.domain.funnel).toBe(true);
    expect(findServeEntry(ts.state.config, serveKey("home.demo.ts.net"), "/pub")).toMatchObject({ funnel: true });

    // Same hostname + path → 409.
    await expect(
      createDomain(
        project.id,
        { stackId: stack.id, service: "app", containerPort: 80, provider: "tailscale", path: "/app" },
        deps(),
      ),
    ).rejects.toMatchObject({ status: 409, code: "duplicate_hostname" });

    // Check → entry present, proxy matches, funnel reported. AllowFunnel is
    // per host:port in Tailscale, so /pub's funnel genuinely exposes /app too.
    const chk = await checkDomain(res.domain.id, deps());
    expect(chk.domain.status).toBe("active");
    expect(chk.checks).toEqual({ entry: true, targetMatch: true, funnel: true });

    // Delete removes the serve entry (other entries survive).
    await deleteDomain(res.domain.id, deps());
    expect(findServeEntry(ts.state.config, serveKey("home.demo.ts.net"), "/app")).toBeNull();
    expect(findServeEntry(ts.state.config, serveKey("home.demo.ts.net"), "/pub")).not.toBeNull();
  });

  it("publishes a host port when the service declares none, and requires one", async () => {
    const { project, stack } = await createProjectWithStack(
      { name: "Bare", stack: { source: "inline", compose: `services:\n  bare:\n    image: nginx\n` } },
      deps(),
    );
    await addIntegration({ kind: "tailscale", name: "Tailscale", secretEnc: null, account: {} });

    // No declared port and none given → 400 host_port_required.
    await expect(
      createDomain(project.id, { stackId: stack.id, service: "bare", containerPort: 80, provider: "tailscale" }, deps()),
    ).rejects.toMatchObject({ status: 400, code: "host_port_required", field: "hostPort" });

    // With a host port → compose edited, redeploy queued, pending until checked.
    const res = await createDomain(
      project.id,
      { stackId: stack.id, service: "bare", containerPort: 80, provider: "tailscale", hostPort: 9099 },
      deps(),
    );
    expect(res.domain.status).toBe("pending");
    expect(res.domain.hostPort).toBe(9099);
    expect(res.deployment).not.toBeNull();
    expect(readFileSync(stack.composePath!, "utf8")).toContain("9099:80");
    const ts = getDemoTailscale();
    expect(findServeEntry(ts.state.config, serveKey("home.demo.ts.net"), "/")).toMatchObject({
      proxy: "http://127.0.0.1:9099",
    });
    await waitForDeployment(res.deployment!.id, { db });
    const chk = await checkDomain(res.domain.id, deps());
    expect(chk.domain.status).toBe("active");
  });

  it("rejects API-key Tailscale integrations (Serve needs the socket)", async () => {
    const { project, stack } = await makeStack();
    await addIntegration({
      kind: "tailscale",
      name: "TS apikey",
      secretEnc: encryptSecret("tskey-api-x"),
      account: { tailnet: "demo" },
    });

    await expect(
      createDomain(project.id, { stackId: stack.id, service: "app", containerPort: 80, provider: "tailscale" }, deps()),
    ).rejects.toMatchObject({ status: 400, code: "socket_required" });
  });
});

describe("provider status + listing", () => {
  it("reports provider status and lists a project's domains", async () => {
    const { project, stack } = await makeStack();
    await addIntegration({
      kind: "cloudflare",
      name: "Cloudflare",
      secretEnc: encryptSecret("demo_cf_token"),
      account: { accountId: DEMO_ACCOUNT_ID, email: "alex@demo.example" },
    });
    await addIntegration({
      kind: "tailscale",
      name: "TS apikey",
      secretEnc: encryptSecret("tskey-api-x"),
      account: { tailnet: "demo" },
    });
    await createDomain(
      project.id,
      { stackId: stack.id, service: "app", containerPort: 80, provider: "port", hostPort: 8085 },
      deps(),
    );

    const status = await domainProviderStatus(deps());
    expect(status.cloudflare).toMatchObject({
      state: "connected",
      zones: expect.arrayContaining([
        { id: "zone-demo", name: "demo.example" },
        { id: "zone-internal", name: "internal.example" },
      ]),
    });
    expect(status.tailscale).toMatchObject({ state: "connected", mode: "apikey" });
    expect(status.host.detected).toBe(true);

    const list = await listProjectDomains(project.slug, deps());
    expect(list.domains).toHaveLength(1);
    expect(list.domains[0]).toMatchObject({
      provider: "port",
      hostPort: 8085,
      service: "app",
      stackName: stack.name,
      projectId: project.id,
    });
    expect(list.providers.tailscale.mode).toBe("apikey");
  });
});
