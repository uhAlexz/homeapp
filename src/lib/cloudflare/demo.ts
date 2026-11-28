import {
  CF_MANAGED_COMMENT,
  CloudflareError,
  tunnelDnsTarget,
  type CloudflareAccount,
  type CloudflareClient,
  type CloudflareZone,
  type DnsRecordInfo,
  type DnsUpsertResult,
  type TunnelIngressRule,
  type TunnelStatusInfo,
} from "./client";

/**
 * Deterministic in-memory Cloudflare for demo mode and tests: one account,
 * two zones (demo.example, internal.example), tunnels and DNS records in a
 * Map. A tunnel "has" connections once it exists — the mock Docker client runs
 * the connector, so the demo connector is always up.
 */

export const DEMO_ACCOUNT_ID = "0123456789abcdef";

interface DemoTunnel {
  id: string;
  name: string;
  accountId: string;
  token: string;
  ingress: TunnelIngressRule[];
  deleted: boolean;
}

export interface DemoCloudflareState {
  accounts: CloudflareAccount[];
  zones: CloudflareZone[];
  tunnels: Map<string, DemoTunnel>;
  /** zoneId → records. */
  dns: Map<string, Map<string, DnsRecordInfo>>;
}

export interface DemoCloudflareClient extends CloudflareClient {
  state: DemoCloudflareState;
}

export function createDemoCloudflare(opts: { accounts?: CloudflareAccount[]; zones?: CloudflareZone[] } = {}): DemoCloudflareClient {
  const state: DemoCloudflareState = {
    accounts: opts.accounts ?? [{ id: DEMO_ACCOUNT_ID, name: "Demo account" }],
    zones: opts.zones ?? [
      { id: "zone-demo", name: "demo.example", status: "active" },
      { id: "zone-internal", name: "internal.example", status: "active" },
    ],
    tunnels: new Map(),
    dns: new Map(),
  };
  let seq = 0;
  const zoneRecords = (zoneId: string) => {
    let z = state.dns.get(zoneId);
    if (!z) {
      z = new Map();
      state.dns.set(zoneId, z);
    }
    return z;
  };

  return {
    state,

    async listAccounts() {
      return state.accounts.map((a) => ({ ...a }));
    },

    async listZones() {
      return state.zones.map((z) => ({ ...z }));
    },

    async findZone(hostname: string) {
      const h = hostname.toLowerCase();
      let best: CloudflareZone | null = null;
      for (const z of state.zones) {
        const name = z.name.toLowerCase();
        if ((h === name || h.endsWith(`.${name}`)) && (!best || name.length > best.name.length)) best = { ...z };
      }
      return best;
    },

    async ensureTunnel(accountId, name, opts = {}) {
      if (opts.existingId) {
        const cur = state.tunnels.get(opts.existingId);
        if (cur && !cur.deleted) return { id: cur.id, name: cur.name, created: false };
      }
      for (const t of state.tunnels.values()) {
        if (t.accountId === accountId && t.name === name && !t.deleted) {
          return { id: t.id, name: t.name, created: false };
        }
      }
      const id = `t-demo-${String(++seq).padStart(4, "0")}`;
      state.tunnels.set(id, {
        id,
        name,
        accountId,
        token: `demo-tunnel-token-${id}`,
        ingress: [{ service: "http_status:404" }],
        deleted: false,
      });
      return { id, name, created: true };
    },

    async getTunnelToken(_accountId, tunnelId) {
      const t = state.tunnels.get(tunnelId);
      return t?.token ?? `demo-tunnel-token-${tunnelId}`;
    },

    async getTunnelConfig(_accountId, tunnelId) {
      const t = state.tunnels.get(tunnelId);
      return (t?.ingress ?? []).filter((r) => r.service !== "http_status:404").map((r) => ({ ...r }));
    },

    async putTunnelConfig(_accountId, tunnelId, ingress) {
      const t = state.tunnels.get(tunnelId);
      if (t) t.ingress = ingress.map((r) => ({ ...r }));
    },

    async getTunnelStatus(_accountId, tunnelId) {
      const t = state.tunnels.get(tunnelId);
      const status: TunnelStatusInfo = t && !t.deleted ? { status: "healthy", connections: 2 } : { status: "inactive", connections: 0 };
      return status;
    },

    async listTunnels(accountId) {
      return [...state.tunnels.values()]
        .filter((t) => t.accountId === accountId && !t.deleted)
        .map((t) => ({ id: t.id, name: t.name, status: "healthy" as const, connections: 2 }));
    },

    async listDnsRecords(zoneId, name) {
      return [...zoneRecords(zoneId).values()].filter((r) => !name || r.name === name).map((r) => ({ ...r }));
    },

    async upsertDnsRecord(zoneId, name, content): Promise<DnsUpsertResult> {
      const z = zoneRecords(zoneId);
      for (const r of z.values()) {
        if (r.name === name && r.type === "CNAME") {
          r.content = content;
          r.proxied = true;
          r.comment = CF_MANAGED_COMMENT;
          return { id: r.id, created: false };
        }
      }
      const id = `dns-${String(++seq).padStart(4, "0")}`;
      z.set(id, { id, name, type: "CNAME", content, proxied: true, ttl: 1, comment: CF_MANAGED_COMMENT });
      return { id, created: true };
    },

    async deleteDnsRecord(zoneId, name) {
      const z = zoneRecords(zoneId);
      let deleted = 0;
      for (const [id, r] of [...z]) {
        if (r.name === name && r.type === "CNAME" && r.content.endsWith(".cfargotunnel.com")) {
          z.delete(id);
          deleted++;
        }
      }
      return deleted;
    },

    async saveDnsRecord(zoneId, input) {
      const z = zoneRecords(zoneId);
      for (const r of z.values()) {
        if (r.name === input.name && r.type === input.type) {
          r.content = input.content;
          if (input.proxied !== undefined) r.proxied = input.proxied;
          r.ttl = input.ttl ?? r.ttl;
          if (input.comment !== undefined) r.comment = input.comment;
          return { record: { ...r }, created: false };
        }
      }
      const id = `dns-${String(++seq).padStart(4, "0")}`;
      const record: DnsRecordInfo = {
        id,
        name: input.name,
        type: input.type,
        content: input.content,
        proxied: input.proxied ?? false,
        ttl: input.ttl ?? 1,
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
      };
      z.set(id, record);
      return { record: { ...record }, created: true };
    },

    async deleteDnsRecordById(zoneId, recordId) {
      if (!zoneRecords(zoneId).delete(recordId)) {
        throw new CloudflareError("not_found", "Cloudflare could not find that DNS record.", {
          hint: "It may have been deleted already — refresh the list.",
        });
      }
    },
  };
}

const g = globalThis as unknown as { __homeDemoCloudflare?: DemoCloudflareClient };

/** Process-wide demo client so DNS/ingress edits persist across API calls. */
export function getDemoCloudflare(): DemoCloudflareClient {
  g.__homeDemoCloudflare ??= createDemoCloudflare();
  return g.__homeDemoCloudflare;
}

/** Test hook. */
export function resetDemoCloudflareForTests(): void {
  g.__homeDemoCloudflare = undefined;
}

export { tunnelDnsTarget };
