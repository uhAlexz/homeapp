/**
 * Cloudflare v4 API client for Home's Domains feature (Cloudflare Tunnel).
 * Pure w.r.t. I/O: `fetch` and the API base are injectable for tests, and the
 * demo client (./demo.ts) implements the same `CloudflareClient` interface.
 *
 * Only what the domains service needs: zones, `cfd_tunnel` management,
 * tunnel token/config/status and proxied CNAME records that point at the
 * tunnel (`<tunnelId>.cfargotunnel.com`). Records Home creates carry the
 * comment "Managed by Home".
 */

export const CF_API_BASE = "https://api.cloudflare.com/client/v4";
export const CF_MANAGED_COMMENT = "Managed by Home";
const TIMEOUT_MS = 15_000;

export interface CloudflareAccount {
  id: string;
  name: string;
}

export interface CloudflareZone {
  id: string;
  name: string;
  status?: string;
  /** True when the zone is paused (Cloudflare stops answering DNS for it). */
  paused?: boolean;
}

/** A live tunnel in the account, as returned by `listTunnels`. */
export interface CloudflareTunnel {
  id: string;
  name: string;
  /** Cloudflare's status string ("healthy", "inactive", "down", …); null when unknown. */
  status: string | null;
  /** Live cloudflared connections Cloudflare sees. 0 = no connector running. */
  connections: number;
}

/** One tunnel ingress rule. `hostname` is absent on the catch-all (http_status:404) rule. */
export interface TunnelIngressRule {
  hostname?: string;
  /** e.g. "http://immich-server:2283" or "http_status:404". */
  service: string;
  /** Optional path prefix (cloudflared matches it as a regular expression). */
  path?: string;
}

export interface TunnelInfo {
  id: string;
  name: string;
  /** True when this call created the tunnel (false = reused an existing one). */
  created: boolean;
}

export interface TunnelStatusInfo {
  /** Cloudflare's status string ("healthy", "inactive", "down", …); null when unknown. */
  status: string | null;
  /** Live cloudflared connections Cloudflare sees. 0 = the connector isn't running. */
  connections: number;
}

export interface DnsRecordInfo {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  /** Seconds; 1 means "automatic" in Cloudflare. */
  ttl?: number;
  /** Cloudflare record comment. `CF_MANAGED_COMMENT` marks records Home owns. */
  comment?: string;
}

/** Create/update payload for `saveDnsRecord` — the module's DNS editor. */
export interface DnsRecordInput {
  type: string;
  name: string;
  content: string;
  /** Seconds; 1 = automatic. Defaults to 1. */
  ttl?: number;
  /** Only A/AAAA/CNAME records can be proxied; undefined omits the flag. */
  proxied?: boolean;
  comment?: string;
}

export interface DnsUpsertResult {
  id: string;
  created: boolean;
}

export type CloudflareErrorCode =
  | "bad_token"
  | "missing_permission"
  | "zone_not_found"
  | "not_found"
  | "network_unreachable"
  | "invalid_request"
  | "provider_error";

/** Errors thrown by the client; the domains service maps them to ServiceError. */
export class CloudflareError extends Error {
  readonly code: CloudflareErrorCode;
  readonly hint?: string;
  /** Suggested HTTP status for API responses. */
  readonly status: number;

  constructor(code: CloudflareErrorCode, message: string, opts: { hint?: string; status?: number } = {}) {
    super(message);
    this.name = "CloudflareError";
    this.code = code;
    this.hint = opts.hint;
    this.status =
      opts.status ??
      (code === "bad_token"
        ? 401
        : code === "missing_permission"
          ? 403
          : code === "zone_not_found" || code === "not_found"
            ? 404
            : code === "invalid_request"
              ? 400
              : code === "network_unreachable"
                ? 504
                : 502);
  }
}

export interface CloudflareClient {
  listAccounts(): Promise<CloudflareAccount[]>;
  listZones(): Promise<CloudflareZone[]>;
  /** Longest-suffix zone match for a hostname ("app.demo.example" → the demo.example zone). */
  findZone(hostname: string): Promise<CloudflareZone | null>;
  /**
   * Find or create the tunnel named `name`. When `existingId` is set and still
   * exists it wins (stable across renames); a deleted tunnel falls through to
   * the name lookup so Home recovers automatically.
   */
  ensureTunnel(accountId: string, name: string, opts?: { existingId?: string | null }): Promise<TunnelInfo>;
  /** Token for `cloudflared tunnel --no-autoupdate run --token <token>` (TUNNEL_TOKEN). */
  getTunnelToken(accountId: string, tunnelId: string): Promise<string>;
  /** Current ingress rules, excluding the trailing catch-all when present. */
  getTunnelConfig(accountId: string, tunnelId: string): Promise<TunnelIngressRule[]>;
  /** Replace the whole ingress list (callers always append the http_status:404 catch-all). */
  putTunnelConfig(accountId: string, tunnelId: string, ingress: TunnelIngressRule[]): Promise<void>;
  getTunnelStatus(accountId: string, tunnelId: string): Promise<TunnelStatusInfo>;
  /** All non-deleted tunnels in the account, with status + live connection count. */
  listTunnels(accountId: string): Promise<CloudflareTunnel[]>;
  listDnsRecords(zoneId: string, name?: string): Promise<DnsRecordInfo[]>;
  /** Create or update the proxied CNAME `<name> → <tunnelId>.cfargotunnel.com`. */
  upsertDnsRecord(zoneId: string, name: string, content: string): Promise<DnsUpsertResult>;
  /** Delete tunnel CNAMEs at `name` (content ends `.cfargotunnel.com`). Returns how many. */
  deleteDnsRecord(zoneId: string, name: string): Promise<number>;
  /**
   * Create a record of `input.type`/`input.name`, or update the existing one.
   * Not tunnel-specific — it backs the module's DNS editor.
   */
  saveDnsRecord(zoneId: string, input: DnsRecordInput): Promise<{ record: DnsRecordInfo; created: boolean }>;
  /** Delete a record by id (the module's DNS editor; domain cleanup uses `deleteDnsRecord`). */
  deleteDnsRecordById(zoneId: string, recordId: string): Promise<void>;
}

interface CfEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
  result_info?: { total_count?: number };
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export function tunnelDnsTarget(tunnelId: string): string {
  return `${tunnelId}.cfargotunnel.com`;
}

export function createCloudflareClient(
  token: string,
  opts: { fetch?: typeof fetch; apiBase?: string } = {},
): CloudflareClient {
  const f = opts.fetch ?? fetch;
  const base = (opts.apiBase ?? CF_API_BASE).replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  /**
   * One API call. `permission` names the exact token permission the endpoint
   * needs so a 403 can tell the user what to add, e.g. "Zone › DNS › Edit".
   */
  async function api<T>(method: string, path: string, permission: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await f(`${base}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timeout = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
      const cause = (err as { cause?: { code?: string } })?.cause?.code;
      throw new CloudflareError(
        "network_unreachable",
        timeout ? "Cloudflare did not answer in time." : `Home could not reach Cloudflare${cause ? ` (${cause})` : ""}.`,
        { hint: "Check the server's internet connection and DNS, then try again." },
      );
    }
    const text = await res.text();
    let json: CfEnvelope<T> | null = null;
    try {
      json = JSON.parse(text) as CfEnvelope<T>;
    } catch {
      /* non-JSON (proxy error page, …) */
    }
    const first = json?.errors?.find((e) => e.message)?.message;
    if (res.status === 401) {
      throw new CloudflareError("bad_token", "Cloudflare rejected this API token.", {
        hint: "Check that the token hasn't expired or been revoked, or paste a new one on Settings › Integrations.",
      });
    }
    if (res.status === 403) {
      throw new CloudflareError("missing_permission", first ?? "This token is missing a permission Home needs.", {
        hint: `Edit the API token in Cloudflare and add "${permission}".`,
      });
    }
    if (res.status === 404) {
      throw new CloudflareError("not_found", first ?? "Cloudflare could not find that object.", {
        hint: "It may have been deleted in the Cloudflare dashboard.",
      });
    }
    if (!res.ok || json?.success === false) {
      throw new CloudflareError("provider_error", first ?? `Cloudflare answered with HTTP ${res.status}.`);
    }
    if (json === null) {
      throw new CloudflareError("provider_error", `Cloudflare answered with HTTP ${res.status} and no JSON.`);
    }
    return json.result as T;
  }

  function normalizeRecord(raw: unknown): DnsRecordInfo | null {
    const r = raw as Record<string, unknown>;
    const id = str(r?.id);
    const name = str(r?.name);
    if (!id || !name) return null;
    const ttl = typeof r.ttl === "number" && r.ttl > 0 ? r.ttl : undefined;
    const comment = str(r.comment);
    return {
      id,
      name,
      type: str(r.type) ?? "CNAME",
      content: str(r.content) ?? "",
      proxied: r.proxied === true,
      ...(ttl ? { ttl } : {}),
      ...(comment ? { comment } : {}),
    };
  }

  return {
    async listAccounts() {
      const res = await api<unknown[]>( "GET", "/accounts?per_page=50", "Account › Cloudflare Tunnel › Edit");
      return (Array.isArray(res) ? res : [])
        .map((a) => ({ id: str((a as Record<string, unknown>).id) ?? "", name: str((a as Record<string, unknown>).name) ?? "" }))
        .filter((a) => a.id);
    },

    async listZones() {
      const res = await api<unknown[]>("GET", "/zones?per_page=50", "Zone › Zone › Read");
      return (Array.isArray(res) ? res : [])
        .map((z) => {
          const raw = z as Record<string, unknown>;
          return {
            id: str(raw.id) ?? "",
            name: str(raw.name) ?? "",
            ...(str(raw.status) ? { status: str(raw.status) } : {}),
            ...(raw.paused === true ? { paused: true } : {}),
          };
        })
        .filter((z) => z.id && z.name);
    },

    async findZone(hostname: string) {
      const zones = await this.listZones();
      const h = hostname.toLowerCase();
      let best: CloudflareZone | null = null;
      for (const z of zones) {
        const name = z.name.toLowerCase();
        if ((h === name || h.endsWith(`.${name}`)) && (!best || name.length > best.name.length)) best = z;
      }
      return best;
    },

    async ensureTunnel(accountId, name, opts = {}) {
      const perm = "Account › Cloudflare Tunnel › Edit";
      if (opts.existingId) {
        try {
          const cur = await api<Record<string, unknown>>(
            "GET",
            `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(opts.existingId)}?is_deleted=false`,
            perm,
          );
          if (cur && str(cur.id) && cur.deleted_at == null) {
            return { id: str(cur.id)!, name: str(cur.name) ?? name, created: false };
          }
        } catch (err) {
          if (!(err instanceof CloudflareError && err.code === "not_found")) throw err;
          // Deleted in the dashboard: fall through and find/create by name.
        }
      }
      const found = await api<unknown[]>(
        "GET",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel?name=${encodeURIComponent(name)}&is_deleted=false&per_page=10`,
        perm,
      );
      const match = (Array.isArray(found) ? found : []).find(
        (t) => str((t as Record<string, unknown>).name) === name && (t as Record<string, unknown>).deleted_at == null,
      );
      if (match) {
        return { id: str((match as Record<string, unknown>).id)!, name, created: false };
      }
      const created = await api<Record<string, unknown>>(
        "POST",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`,
        perm,
        { name, config_src: "cloudflare" },
      );
      return { id: str(created?.id)!, name: str(created?.name) ?? name, created: true };
    },

    async getTunnelToken(accountId, tunnelId) {
      const res = await api<unknown>(
        "GET",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/token`,
        "Account › Cloudflare Tunnel › Edit",
      );
      const token = str(res);
      if (!token) throw new CloudflareError("provider_error", "Cloudflare did not return a tunnel token.");
      return token;
    },

    async getTunnelConfig(accountId, tunnelId) {
      const res = await api<Record<string, unknown>>(
        "GET",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
        "Account › Cloudflare Tunnel › Read",
      );
      const config = (res?.config ?? res) as Record<string, unknown>;
      const ingress = Array.isArray(config?.ingress) ? (config.ingress as Record<string, unknown>[]) : [];
      const rules: TunnelIngressRule[] = [];
      for (const r of ingress) {
        const service = str(r.service);
        if (!service || service === "http_status:404") continue;
        rules.push({ ...(str(r.hostname) ? { hostname: str(r.hostname) } : {}), service, ...(str(r.path) ? { path: str(r.path) } : {}) });
      }
      return rules;
    },

    async putTunnelConfig(accountId, tunnelId, ingress) {
      await api<unknown>(
        "PUT",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
        "Account › Cloudflare Tunnel › Edit",
        { config: { ingress } },
      );
    },

    async getTunnelStatus(accountId, tunnelId) {
      const res = await api<Record<string, unknown>>(
        "GET",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}`,
        "Account › Cloudflare Tunnel › Read",
      );
      const connections = Array.isArray(res?.connections) ? (res.connections as unknown[]) : [];
      const live = connections.filter((c) => (c as Record<string, unknown>).is_pending !== true);
      return { status: str(res?.status) ?? null, connections: live.length };
    },

    async listTunnels(accountId) {
      const res = await api<unknown[]>(
        "GET",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel?is_deleted=false&per_page=50`,
        "Account › Cloudflare Tunnel › Read",
      );
      const out: CloudflareTunnel[] = [];
      for (const raw of Array.isArray(res) ? res : []) {
        const t = raw as Record<string, unknown>;
        const id = str(t.id);
        if (!id) continue;
        const connections = Array.isArray(t.connections) ? (t.connections as unknown[]) : [];
        const live = connections.filter((c) => (c as Record<string, unknown>).is_pending !== true);
        out.push({ id, name: str(t.name) ?? "", status: str(t.status) ?? null, connections: live.length });
      }
      return out;
    },

    async listDnsRecords(zoneId, name) {
      const qs = new URLSearchParams({ per_page: "50" });
      if (name) qs.set("name", name);
      const res = await api<unknown[]>("GET", `/zones/${encodeURIComponent(zoneId)}/dns_records?${qs}`, "Zone › DNS › Read");
      return (Array.isArray(res) ? res : []).map(normalizeRecord).filter((r): r is DnsRecordInfo => r !== null);
    },

    async upsertDnsRecord(zoneId, name, content) {
      const perm = "Zone › DNS › Edit";
      const existing = (await this.listDnsRecords(zoneId, name)).find((r) => r.type === "CNAME" && r.name === name);
      const body = { type: "CNAME", name, content, proxied: true, ttl: 1, comment: CF_MANAGED_COMMENT };
      if (existing) {
        if (existing.content === content && existing.proxied) return { id: existing.id, created: false };
        const res = await api<Record<string, unknown>>(
          "PUT",
          `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(existing.id)}`,
          perm,
          body,
        );
        return { id: str(res?.id) ?? existing.id, created: false };
      }
      const res = await api<Record<string, unknown>>("POST", `/zones/${encodeURIComponent(zoneId)}/dns_records`, perm, body);
      return { id: str(res?.id)!, created: true };
    },

    async deleteDnsRecord(zoneId, name) {
      const perm = "Zone › DNS › Edit";
      const records = await this.listDnsRecords(zoneId, name);
      let deleted = 0;
      for (const r of records) {
        // Only records Home manages: tunnel CNAMEs.
        if (r.type !== "CNAME" || !r.content.endsWith(".cfargotunnel.com")) continue;
        await api<unknown>(
          "DELETE",
          `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(r.id)}`,
          perm,
        );
        deleted++;
      }
      return deleted;
    },

    async saveDnsRecord(zoneId, input) {
      const perm = "Zone › DNS › Edit";
      const existing = (await this.listDnsRecords(zoneId, input.name)).find(
        (r) => r.type === input.type && r.name === input.name,
      );
      const body: Record<string, unknown> = {
        type: input.type,
        name: input.name,
        content: input.content,
        ttl: input.ttl ?? 1,
      };
      if (input.proxied !== undefined) body.proxied = input.proxied;
      if (input.comment !== undefined) body.comment = input.comment;
      if (existing) {
        const res = await api<Record<string, unknown>>(
          "PUT",
          `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(existing.id)}`,
          perm,
          body,
        );
        return { record: normalizeRecord(res) ?? { ...existing, content: input.content }, created: false };
      }
      const res = await api<Record<string, unknown>>(
        "POST",
        `/zones/${encodeURIComponent(zoneId)}/dns_records`,
        perm,
        body,
      );
      const record = normalizeRecord(res);
      if (!record) throw new CloudflareError("provider_error", "Cloudflare did not return the saved record.");
      return { record, created: true };
    },

    async deleteDnsRecordById(zoneId, recordId) {
      await api<unknown>(
        "DELETE",
        `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`,
        "Zone › DNS › Edit",
      );
    },
  };
}
