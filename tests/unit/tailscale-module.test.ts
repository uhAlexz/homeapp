import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type Db } from "@/lib/db/client";
import { domains, integrations, projects, stacks, type Domain, type Integration, type Project, type Stack } from "@/lib/db/schema";
import {
  getDemoTailscale,
  isSocketIntegration,
  resetDemoTailscaleForTests,
  serveKey,
  TailscaleError,
  upsertServeEntry,
  type TailscaleClient,
} from "@/lib/tailscale";
import { tailscaleDevices, tailscaleModuleStatus, tailscaleServeEntries, type TailscaleDeps } from "@/lib/tailscale/service";

/**
 * Tailscale module service tests (src/lib/tailscale/service.ts) — per-integration
 * status, device lists and serve-entry correlation against the test DB and the
 * deterministic demo tailscaled.
 */

let db: Db;

beforeEach(() => {
  resetDemoTailscaleForTests();
  db = createTestDb();
});

const deps = (): TailscaleDeps => ({
  db,
  tailscale: (i) => (isSocketIntegration(i) ? getDemoTailscale() : null),
});

async function addIntegration(partial: Partial<Integration> = {}): Promise<Integration> {
  const now = new Date();
  const row: Integration = {
    id: randomUUID(),
    kind: "tailscale",
    name: "Tailscale",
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

async function addProjectWithStack(): Promise<{ project: Project; stack: Stack }> {
  const now = new Date();
  const project: Project = {
    id: randomUUID(),
    name: "Media",
    slug: "media",
    kind: "compose",
    composePath: null,
    composeProject: null,
    description: null,
    icon: null,
    createdAt: now,
    updatedAt: now,
  };
  const stack: Stack = {
    id: randomUUID(),
    projectId: project.id,
    name: "app",
    slug: "app",
    composeProject: "media",
    source: "inline",
    composePath: "/tmp/compose.yaml",
    managed: true,
    templateId: null,
    git: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(projects).values(project);
  await db.insert(stacks).values(stack);
  return { project, stack };
}

async function addDomain(stack: Stack, partial: Partial<Domain> = {}): Promise<Domain> {
  const now = new Date();
  const row: Domain = {
    id: randomUUID(),
    stackId: stack.id,
    service: "app",
    containerPort: 80,
    hostname: "home.demo.ts.net",
    provider: "tailscale",
    hostPort: 8080,
    path: null,
    integrationId: null,
    status: "active",
    lastError: null,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
  await db.insert(domains).values(row);
  return row;
}

describe("tailscaleModuleStatus", () => {
  it("reports an empty list when nothing is connected", async () => {
    expect(await tailscaleModuleStatus(deps())).toEqual({ integrations: [] });
  });

  it("socket integrations get live backend state, self device and peer count", async () => {
    const row = await addIntegration({ account: { tailnet: "demo.ts.net" } });
    const { integrations: out } = await tailscaleModuleStatus(deps());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: row.id,
      mode: "socket",
      state: "connected",
      backendState: "Running",
      tailnet: "demo.ts.net",
      magicDnsSuffix: "demo.ts.net",
      peerCount: 3,
      deviceCount: 4,
    });
    expect(out[0]!.self).toMatchObject({ hostname: "home", dnsName: "home.demo.ts.net", online: true });
    expect(out[0]!.self!.addresses.length).toBeGreaterThan(0);
  });

  it("socket errors become error rows with the TailscaleError hint", async () => {
    await addIntegration();
    const failing: TailscaleClient = {
      status: async () => {
        throw new TailscaleError("socket_unavailable", "Tailscale's local socket is not available (ENOENT).", {
          hint: "Mount it.",
        });
      },
      getServeConfig: async () => ({ etag: null, config: {} }),
      putServeConfig: async () => {},
    };
    const { integrations: out } = await tailscaleModuleStatus({ db, tailscale: () => failing });
    expect(out[0]).toMatchObject({
      state: "error",
      error: "Tailscale's local socket is not available (ENOENT).",
      hint: "Mount it.",
    });
  });

  it("API-key integrations report stored status without inventing live data", async () => {
    await addIntegration({ secretEnc: "enc", account: { tailnet: "-", devices: 7 } });
    const { integrations: out } = await tailscaleModuleStatus(deps());
    expect(out[0]).toMatchObject({ mode: "apikey", state: "connected", deviceCount: 7, tailnet: null, peerCount: null, self: null });
  });

  it("API-key integrations surface the stored error", async () => {
    await addIntegration({ secretEnc: "enc", status: "error", lastError: "Tailscale rejected this API key." });
    const { integrations: out } = await tailscaleModuleStatus(deps());
    expect(out[0]).toMatchObject({ mode: "apikey", state: "error", error: "Tailscale rejected this API key." });
  });
});

describe("tailscaleDevices", () => {
  it("lists self and peers for socket integrations", async () => {
    await addIntegration();
    const { integrations: out } = await tailscaleDevices(deps());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ mode: "socket", state: "ok" });
    expect(out[0]!.self).toMatchObject({ hostname: "home" });
    expect(out[0]!.peers.map((p) => p.hostname).sort()).toEqual(["laptop", "phone", "workstation"]);
    expect(out[0]!.peers.find((p) => p.hostname === "phone")).toMatchObject({ online: false });
  });

  it("API-key integrations are unsupported, not faked", async () => {
    await addIntegration({ secretEnc: "enc" });
    const { integrations: out } = await tailscaleDevices(deps());
    expect(out[0]).toMatchObject({ mode: "apikey", state: "unsupported", peers: [], self: null });
    expect(out[0]!.hint).toContain("socket");
  });
});

describe("tailscaleServeEntries", () => {
  it("correlates live serve entries with Home domains and flags stale ones", async () => {
    const { project, stack } = await addProjectWithStack();
    const live = await addDomain(stack, { path: null });
    const stale = await addDomain(stack, { path: "/grafana", status: "error", lastError: "The serve entry is missing." });

    const demo = getDemoTailscale();
    const { config } = await demo.getServeConfig();
    await demo.putServeConfig(
      upsertServeEntry(config, {
        key: serveKey("home.demo.ts.net", 443),
        path: "/",
        proxy: "http://127.0.0.1:8080",
        funnel: true,
      }),
    );
    // An entry created outside Home — no domain points at it.
    const { config: c2 } = await demo.getServeConfig();
    await demo.putServeConfig(
      upsertServeEntry(c2, { key: serveKey("home.demo.ts.net", 443), path: "/private", proxy: "http://127.0.0.1:9" }),
    );

    await addIntegration();
    const res = await tailscaleServeEntries(deps());

    expect(res.integrations).toHaveLength(1);
    expect(res.integrations[0]).toMatchObject({ mode: "socket", state: "ok" });
    expect(res.integrations[0]!.entries).toHaveLength(2);

    const root = res.integrations[0]!.entries.find((e) => e.path === "/")!;
    expect(root).toMatchObject({ host: "home.demo.ts.net", port: 443, proxy: "http://127.0.0.1:8080", funnel: true });
    expect(root.domain).toMatchObject({ id: live.id, live: true, projectSlug: project.slug, projectName: "Media", stackName: "app" });

    const outside = res.integrations[0]!.entries.find((e) => e.path === "/private")!;
    expect(outside.domain).toBeNull();

    expect(res.domains.find((d) => d.id === live.id)).toMatchObject({ live: true });
    expect(res.domains.find((d) => d.id === stale.id)).toMatchObject({ live: false });
  });

  it("socket failures come back unavailable; apikey rows unsupported", async () => {
    const failing: TailscaleClient = {
      status: async () => {
        throw new TailscaleError("socket_unavailable", "no socket");
      },
      getServeConfig: async () => {
        throw new TailscaleError("socket_unavailable", "no socket", { hint: "Mount it." });
      },
      putServeConfig: async () => {},
    };
    await addIntegration({ secretEnc: "enc" });
    await addIntegration();
    const res = await tailscaleServeEntries({ db, tailscale: (i) => (isSocketIntegration(i) ? failing : null) });
    expect(res.integrations.find((i) => i.mode === "apikey")).toMatchObject({ state: "unsupported" });
    expect(res.integrations.find((i) => i.mode === "socket")).toMatchObject({ state: "unavailable", hint: "Mount it." });
  });
});
