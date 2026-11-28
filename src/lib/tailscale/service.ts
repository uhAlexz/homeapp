import { asc, eq, inArray } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { domains, integrations, projects, stacks, type Domain, type Integration } from "@/lib/db/schema";
import {
  isSocketIntegration,
  listServeEntries,
  normalizeServePath,
  tailscaleClientFor,
  TailscaleError,
  type ServeEntry,
  type TailscaleClient,
  type TailscaleDevice,
} from "./index";
import type {
  TailscaleDeviceView,
  TailscaleDevicesResponse,
  TailscaleDomainRef,
  TailscaleIntegrationDevices,
  TailscaleIntegrationServe,
  TailscaleIntegrationStatus,
  TailscaleServeResponse,
  TailscaleStatusResponse,
} from "./types";

/**
 * Read-side queries for the Tailscale module page (/modules/tailscale).
 * Everything here is per-integration: socket integrations report live data
 * from tailscaled, API-key integrations report what the last verify stored —
 * the control-plane client surface only does LocalAPI serve ops, so nothing
 * is fabricated for them.
 */

export interface TailscaleDeps {
  db?: Db;
  /** Injectable client factory (tests + demo pick the in-memory fake). */
  tailscale?: (integration: Integration) => TailscaleClient | null;
}

const APIKEY_HINT =
  "This connection uses an API key, which can only report status. Reconnect Tailscale in socket mode (Settings › Integrations) to see devices and manage Serve.";
const SOCKET_HINT = "Mount /var/run/tailscale/tailscaled.sock into Home (see compose.yaml), or reconnect with an API key.";

async function tailscaleIntegrations(db: Db): Promise<Integration[]> {
  return db.select().from(integrations).where(eq(integrations.kind, "tailscale")).orderBy(asc(integrations.createdAt));
}

function accountString(account: Record<string, unknown> | null, key: string): string | null {
  const v = account?.[key];
  return typeof v === "string" && v ? v : null;
}

function accountNumber(account: Record<string, unknown> | null, key: string): number | null {
  const v = account?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** "-" is the API-key verify's stand-in for "tailnet unknown". */
function accountTailnet(account: Record<string, unknown> | null): string | null {
  const t = accountString(account, "tailnet");
  return t && t !== "-" ? t : null;
}

function deviceView(d: TailscaleDevice): TailscaleDeviceView {
  return {
    hostname: d.hostname,
    dnsName: d.dnsName,
    addresses: d.addresses,
    os: d.os,
    online: d.online,
    lastSeen: d.lastSeen,
  };
}

function errorFields(err: unknown): { error: string; hint: string | null } {
  if (err instanceof TailscaleError) return { error: err.message, hint: err.hint ?? null };
  return {
    error: err instanceof Error ? err.message : "Tailscale's local API failed.",
    hint: SOCKET_HINT,
  };
}

/**
 * GET /api/tailscale/status — one row per Tailscale integration. Socket rows
 * get a live `status()` call (backend state, this device, peer count); the
 * stored status is only a fallback when tailscaled can't be reached. API-key
 * rows mirror domainProviderStatus's "ok → connected" mapping.
 */
export async function tailscaleModuleStatus(deps: TailscaleDeps = {}): Promise<TailscaleStatusResponse> {
  const db = deps.db ?? getDb();
  const factory = deps.tailscale ?? tailscaleClientFor;
  const out: TailscaleIntegrationStatus[] = [];

  for (const row of await tailscaleIntegrations(db)) {
    const socket = isSocketIntegration(row);
    const status: TailscaleIntegrationStatus = {
      id: row.id,
      name: row.name,
      mode: socket ? "socket" : "apikey",
      state: row.status === "ok" ? "connected" : "error",
      error: null,
      hint: null,
      tailnet: accountTailnet(row.account),
      backendState: null,
      magicDnsSuffix: null,
      self: null,
      peerCount: null,
      deviceCount: accountNumber(row.account, "devices"),
      lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    };

    if (!socket) {
      if (status.state === "error") status.error = row.lastError ?? "The saved API key stopped working.";
      out.push(status);
      continue;
    }

    const client = factory(row);
    if (!client) {
      status.state = "error";
      status.error = "Home can't reach the local tailscaled.";
      status.hint = SOCKET_HINT;
      out.push(status);
      continue;
    }
    try {
      const s = await client.status();
      const peers = s.peers ?? [];
      status.state = "connected";
      status.backendState = s.backendState;
      status.magicDnsSuffix = s.magicDnsSuffix;
      status.tailnet = s.tailnet ?? status.tailnet;
      status.self = s.self
        ? deviceView(s.self)
        : s.dnsName || s.hostname
          ? { hostname: s.hostname, dnsName: s.dnsName, addresses: [], os: null, online: null, lastSeen: null }
          : null;
      status.peerCount = peers.length;
      status.deviceCount = peers.length + 1;
    } catch (err) {
      const e = errorFields(err);
      status.state = "error";
      status.error = e.error;
      status.hint = e.hint;
    }
    out.push(status);
  }
  return { integrations: out };
}

/**
 * GET /api/tailscale/devices — self + peers for socket integrations. API-key
 * rows come back "unsupported": the TailscaleClient surface is LocalAPI-only.
 */
export async function tailscaleDevices(deps: TailscaleDeps = {}): Promise<TailscaleDevicesResponse> {
  const db = deps.db ?? getDb();
  const factory = deps.tailscale ?? tailscaleClientFor;
  const out: TailscaleIntegrationDevices[] = [];

  for (const row of await tailscaleIntegrations(db)) {
    const base = { id: row.id, name: row.name };
    if (!isSocketIntegration(row)) {
      out.push({ ...base, mode: "apikey", state: "unsupported", error: null, hint: APIKEY_HINT, self: null, peers: [] });
      continue;
    }
    const client = factory(row);
    if (!client) {
      out.push({
        ...base,
        mode: "socket",
        state: "unavailable",
        error: "Home can't reach the local tailscaled.",
        hint: SOCKET_HINT,
        self: null,
        peers: [],
      });
      continue;
    }
    try {
      const s = await client.status();
      out.push({
        ...base,
        mode: "socket",
        state: "ok",
        error: null,
        hint: null,
        self: s.self
          ? deviceView(s.self)
          : s.dnsName || s.hostname
            ? { hostname: s.hostname, dnsName: s.dnsName, addresses: [], os: null, online: null, lastSeen: null }
            : null,
        peers: (s.peers ?? []).map(deviceView),
      });
    } catch (err) {
      const e = errorFields(err);
      out.push({ ...base, mode: "socket", state: "unavailable", error: e.error, hint: e.hint, self: null, peers: [] });
    }
  }
  return { integrations: out };
}

function domainRef(
  d: Domain,
  ctx: { stackName: string | null; projectSlug: string | null; projectName: string | null },
): TailscaleDomainRef {
  return {
    id: d.id,
    hostname: d.hostname,
    path: d.path,
    status: d.status,
    lastError: d.lastError,
    service: d.service,
    hostPort: d.hostPort,
    stackName: ctx.stackName,
    projectSlug: ctx.projectSlug,
    projectName: ctx.projectName,
    url: d.hostname ? `https://${d.hostname}${d.path ?? ""}` : null,
    live: false,
  };
}

/**
 * GET /api/tailscale/serve — the live `tailscale serve` config per socket
 * integration, plus every Home tailscale domain marked live when an entry
 * backs it (hostname + path match; entries are always on :443 for Home).
 */
export async function tailscaleServeEntries(deps: TailscaleDeps = {}): Promise<TailscaleServeResponse> {
  const db = deps.db ?? getDb();
  const factory = deps.tailscale ?? tailscaleClientFor;

  const domainRows = await db.select().from(domains).where(eq(domains.provider, "tailscale")).orderBy(asc(domains.createdAt));
  const stackIds = [...new Set(domainRows.map((d) => d.stackId))];
  const stackRows = stackIds.length ? await db.select().from(stacks).where(inArray(stacks.id, stackIds)) : [];
  const projectIds = [...new Set(stackRows.map((s) => s.projectId))];
  const projectRows = projectIds.length ? await db.select().from(projects).where(inArray(projects.id, projectIds)) : [];
  const stackById = new Map(stackRows.map((s) => [s.id, s]));
  const projectById = new Map(projectRows.map((p) => [p.id, p]));

  const refs = domainRows.map((d) => {
    const stack = stackById.get(d.stackId);
    const project = stack ? projectById.get(stack.projectId) : undefined;
    return domainRef(d, {
      stackName: stack?.name ?? null,
      projectSlug: project?.slug ?? null,
      projectName: project?.name ?? null,
    });
  });
  // A serve entry matches a Home domain on hostname + normalized path.
  const refFor = (e: ServeEntry): TailscaleDomainRef | null => {
    const r = refs.find((d) => d.hostname === e.host && normalizeServePath(d.path) === e.path);
    return r ? { ...r, live: true } : null;
  };

  const out: TailscaleIntegrationServe[] = [];
  const allEntries: ServeEntry[] = [];

  for (const row of await tailscaleIntegrations(db)) {
    const base = { id: row.id, name: row.name };
    if (!isSocketIntegration(row)) {
      out.push({ ...base, mode: "apikey", state: "unsupported", error: null, hint: APIKEY_HINT, entries: [] });
      continue;
    }
    const client = factory(row);
    if (!client) {
      out.push({
        ...base,
        mode: "socket",
        state: "unavailable",
        error: "Home can't reach the local tailscaled.",
        hint: SOCKET_HINT,
        entries: [],
      });
      continue;
    }
    try {
      const { config } = await client.getServeConfig();
      const entries = listServeEntries(config);
      out.push({
        ...base,
        mode: "socket",
        state: "ok",
        error: null,
        hint: null,
        entries: entries.map((e) => ({ host: e.host, port: e.port, path: e.path, proxy: e.proxy, funnel: e.funnel, domain: refFor(e) })),
      });
      allEntries.push(...entries);
    } catch (err) {
      const e = errorFields(err);
      out.push({ ...base, mode: "socket", state: "unavailable", error: e.error, hint: e.hint, entries: [] });
    }
  }

  const domainRefs = refs.map((r) => ({
    ...r,
    live: allEntries.some((e) => e.host === r.hostname && e.path === normalizeServePath(r.path)),
  }));
  return { integrations: out, domains: domainRefs };
}
