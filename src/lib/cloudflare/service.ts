import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { domains, integrations, projects, stacks, type Integration } from "@/lib/db/schema";
import { ServiceError } from "@/lib/errors";
import { getIntegrationSecret } from "@/lib/integrations/service";
import {
  CF_MANAGED_COMMENT,
  CloudflareError,
  cloudflareClientFor,
  type CloudflareClient,
  type DnsRecordInfo,
} from "./index";
import type {
  CloudflareIntegrationView,
  CloudflareRecordView,
  CloudflareStatusResponse,
  CloudflareTunnelsResponse,
  CloudflareTunnelView,
  CloudflareZonesResponse,
  CloudflareZoneView,
} from "./types";

export type * from "./types";

/**
 * The Cloudflare module's read model: status of every saved Cloudflare
 * integration, the zones and tunnels each token can see, and DNS record
 * create/delete for the editor. Shares the domains engine's client factory —
 * `demo_…` tokens (and demo mode) get the in-memory fake automatically.
 *
 * Tokens are decrypted server-side only; nothing here ever returns one.
 */

export interface CloudflareModuleDeps {
  db?: Db;
  /** Injectable client factory (tests); defaults pick the demo client in demo mode. */
  cloudflare?: (token: string, integration: Integration) => CloudflareClient;
  userId?: string | null;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const createRecordSchema = z.object({
  type: z.string().trim().min(1, "Pick a record type.").max(10),
  name: z.string().trim().min(1, "Enter a name.").max(253),
  content: z.string().trim().min(1, "Enter the record value.").max(500),
  /** Seconds; 1 = automatic. */
  ttl: z.number({ error: "Enter a TTL in seconds." }).int("Use a whole number of seconds.").min(1).max(86400).optional(),
  proxied: z.boolean().optional(),
  integrationId: z.string().trim().max(100).optional(),
});

export type CreateRecordInput = z.infer<typeof createRecordSchema>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function cloudflareIntegrations(db: Db): Promise<Integration[]> {
  return db.select().from(integrations).where(eq(integrations.kind, "cloudflare")).orderBy(asc(integrations.createdAt));
}

/** Decrypt the integration's token and build its client. Secrets never leave this layer. */
async function clientFor(row: Integration, deps: CloudflareModuleDeps): Promise<CloudflareClient> {
  const db = deps.db ?? getDb();
  let token: string | null;
  try {
    ({ token } = await getIntegrationSecret(row.id, db));
  } catch {
    token = null;
  }
  if (!token) {
    throw new ServiceError(400, `${row.name} has no readable API token.`, {
      code: "bad_token",
      hint: "Reconnect Cloudflare on Settings › Integrations.",
    });
  }
  return (deps.cloudflare ?? ((t) => cloudflareClientFor(t)))(token, row);
}

function accountString(account: Record<string, unknown> | null, key: string): string | null {
  const v = account?.[key];
  return typeof v === "string" && v ? v : null;
}

function accountLabelOf(account: Record<string, unknown> | null): string | null {
  if (!account) return null;
  for (const k of ["name", "login", "email", "accountName"]) {
    const v = account[k];
    if (typeof v === "string" && v) return v;
  }
  return null;
}

/** The Cloudflare account id stored by verification (`accountId`, `id` or `accounts[0].id`). */
export function cloudflareAccountId(account: Record<string, unknown> | null): string | null {
  const direct = account?.accountId ?? account?.id;
  if (typeof direct === "string" && direct) return direct;
  const list = account?.accounts;
  if (Array.isArray(list) && list.length > 0) {
    const first = list[0] as Record<string, unknown>;
    const id = first?.id;
    if (typeof id === "string" && id) return id;
  }
  return null;
}

function toServiceError(err: unknown): ServiceError {
  if (err instanceof ServiceError) return err;
  if (err instanceof CloudflareError) {
    return new ServiceError(err.status, err.message, { code: err.code, hint: err.hint });
  }
  if (err instanceof Error) return new ServiceError(502, err.message, { code: "provider_error" });
  return new ServiceError(502, "The Cloudflare request failed.", { code: "provider_error" });
}

function toRecordView(r: DnsRecordInfo): CloudflareRecordView {
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    content: r.content,
    ttl: r.ttl ?? null,
    proxied: r.proxied,
    comment: r.comment ?? null,
    managed: r.comment === CF_MANAGED_COMMENT,
  };
}

/**
 * Resolve which integration a zone belongs to. An explicit `integrationId`
 * wins (and is validated); otherwise every connected account's zone list is
 * scanned and the first match owns it.
 */
async function resolveZoneIntegration(
  zoneId: string,
  integrationId: string | null | undefined,
  deps: CloudflareModuleDeps,
): Promise<{ integration: Integration; client: CloudflareClient }> {
  const db = deps.db ?? getDb();
  if (integrationId) {
    const rows = await db.select().from(integrations).where(eq(integrations.id, integrationId)).limit(1);
    const row = rows[0];
    if (!row || row.kind !== "cloudflare") {
      throw new ServiceError(404, "Integration not found.", { code: "not_found" });
    }
    return { integration: row, client: await clientFor(row, deps) };
  }
  const rows = await cloudflareIntegrations(db);
  if (rows.length === 0) {
    throw new ServiceError(400, "Connect Cloudflare first.", {
      code: "integration_required",
      hint: "Go to Settings › Integrations and connect Cloudflare, then try again.",
    });
  }
  for (const row of rows) {
    try {
      const client = await clientFor(row, deps);
      if ((await client.listZones()).some((z) => z.id === zoneId)) return { integration: row, client };
    } catch {
      // Broken token — try the next integration.
    }
  }
  throw new ServiceError(404, "No connected Cloudflare account can see that zone.", {
    code: "zone_not_found",
    hint: "Check the token has Zone › Zone › Read for that domain, then try again.",
  });
}

// ---------------------------------------------------------------------------
// Status (GET /api/cloudflare/status)
// ---------------------------------------------------------------------------

export async function cloudflareStatus(deps: CloudflareModuleDeps = {}): Promise<CloudflareStatusResponse> {
  const db = deps.db ?? getDb();
  const rows = await cloudflareIntegrations(db);
  const out: CloudflareIntegrationView[] = [];
  for (const row of rows) {
    const base = {
      id: row.id,
      name: row.name,
      accountLabel: accountLabelOf(row.account),
      accountId: cloudflareAccountId(row.account),
      tunnelId: accountString(row.account, "tunnelId"),
      tunnelName: accountString(row.account, "tunnelName"),
    };
    try {
      const client = await clientFor(row, deps);
      const zones = await client.listZones();
      out.push({ ...base, state: "connected", zones: zones.length, error: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not reach Cloudflare.";
      out.push({ ...base, state: "error", zones: null, error: message });
    }
  }
  return { integrations: out };
}

// ---------------------------------------------------------------------------
// Zones (GET /api/cloudflare/zones)
// ---------------------------------------------------------------------------

export async function listCloudflareZones(deps: CloudflareModuleDeps = {}): Promise<CloudflareZonesResponse> {
  const db = deps.db ?? getDb();
  const rows = await cloudflareIntegrations(db);
  const zones: CloudflareZoneView[] = [];
  for (const row of rows) {
    try {
      const client = await clientFor(row, deps);
      for (const z of await client.listZones()) {
        zones.push({
          id: z.id,
          name: z.name,
          status: z.status ?? null,
          paused: z.paused === true,
          integrationId: row.id,
          integrationName: row.name,
        });
      }
    } catch {
      // A broken integration contributes no zones — the status card reports it.
    }
  }
  zones.sort((a, b) => a.name.localeCompare(b.name));
  return { zones };
}

// ---------------------------------------------------------------------------
// Tunnels (GET /api/cloudflare/tunnels)
// ---------------------------------------------------------------------------

export async function listCloudflareTunnels(deps: CloudflareModuleDeps = {}): Promise<CloudflareTunnelsResponse> {
  const db = deps.db ?? getDb();
  const rows = await cloudflareIntegrations(db);
  const domainRows = await db.select().from(domains).where(eq(domains.provider, "cloudflare"));
  // Domain → owning project, for deep links to its Domains tab.
  const stackIds = [...new Set(domainRows.map((d) => d.stackId))];
  const stackRows = stackIds.length ? await db.select().from(stacks).where(inArray(stacks.id, stackIds)) : [];
  const stackById = new Map(stackRows.map((s) => [s.id, s]));
  const projectIds = [...new Set(stackRows.map((s) => s.projectId))];
  const projectRows = projectIds.length ? await db.select().from(projects).where(inArray(projects.id, projectIds)) : [];
  const projectById = new Map(projectRows.map((p) => [p.id, p]));
  const tunnels: CloudflareTunnelView[] = [];
  for (const row of rows) {
    const accountId = cloudflareAccountId(row.account);
    if (!accountId) continue;
    try {
      const client = await clientFor(row, deps);
      const mine = await client.listTunnels(accountId);
      for (const t of mine) {
        // Correlate: ingress hostnames → rows in the domains table (hostnames are unique).
        let routed: CloudflareTunnelView["domains"] = [];
        try {
          const config = await client.getTunnelConfig(accountId, t.id);
          const hostnames = new Set(
            config.map((r) => r.hostname?.toLowerCase()).filter((h): h is string => !!h),
          );
          routed = domainRows
            .filter((d) => d.hostname && hostnames.has(d.hostname.toLowerCase()))
            .map((d) => {
              const project = stackById.get(d.stackId) ? projectById.get(stackById.get(d.stackId)!.projectId) : undefined;
              return {
                id: d.id,
                hostname: d.hostname,
                status: d.status,
                projectSlug: project?.slug ?? null,
                projectName: project?.name ?? null,
              };
            });
        } catch {
          // Config unreadable — still show the tunnel, without domain links.
        }
        tunnels.push({
          id: t.id,
          name: t.name,
          status: t.status,
          connections: t.connections,
          integrationId: row.id,
          integrationName: row.name,
          managedByHome: accountString(row.account, "tunnelId") === t.id,
          domains: routed,
        });
      }
    } catch {
      // A broken integration contributes no tunnels — the status card reports it.
    }
  }
  return { tunnels };
}

// ---------------------------------------------------------------------------
// DNS records (GET/POST …/zones/[zoneId]/records, DELETE …/records/[recordId])
// ---------------------------------------------------------------------------

export async function listZoneRecords(
  zoneId: string,
  integrationId: string | null | undefined,
  deps: CloudflareModuleDeps = {},
): Promise<{ records: CloudflareRecordView[] }> {
  const { client } = await resolveZoneIntegration(zoneId, integrationId, deps);
  try {
    const records = await client.listDnsRecords(zoneId);
    return { records: records.map(toRecordView) };
  } catch (err) {
    throw toServiceError(err);
  }
}

export async function createZoneRecord(
  zoneId: string,
  input: CreateRecordInput,
  deps: CloudflareModuleDeps = {},
): Promise<{ record: CloudflareRecordView; created: boolean }> {
  const { client } = await resolveZoneIntegration(zoneId, input.integrationId, deps);
  const type = input.type.toUpperCase();
  let result: { record: DnsRecordInfo; created: boolean };
  try {
    result = await client.saveDnsRecord(zoneId, {
      type,
      name: input.name,
      content: input.content,
      ...(input.ttl !== undefined ? { ttl: input.ttl } : {}),
      ...(input.proxied !== undefined ? { proxied: input.proxied } : {}),
    });
  } catch (err) {
    throw toServiceError(err);
  }
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: result.created ? "cloudflare.record.create" : "cloudflare.record.update",
      target: `${type} ${input.name}`,
      details: { zoneId, recordId: result.record.id, content: input.content },
    },
    deps.db ?? getDb(),
  );
  return { record: toRecordView(result.record), created: result.created };
}

export async function deleteZoneRecord(
  zoneId: string,
  recordId: string,
  integrationId: string | null | undefined,
  deps: CloudflareModuleDeps = {},
): Promise<void> {
  const db = deps.db ?? getDb();
  const { client } = await resolveZoneIntegration(zoneId, integrationId, deps);
  let targetName = recordId;
  try {
    const records = await client.listDnsRecords(zoneId);
    const target = records.find((r) => r.id === recordId);
    if (!target) {
      throw new ServiceError(404, "DNS record not found.", {
        code: "not_found",
        hint: "It may have been deleted already — refresh the list.",
      });
    }
    targetName = `${target.type} ${target.name}`;
    if (target.comment === CF_MANAGED_COMMENT) {
      throw new ServiceError(400, `${target.name} is managed by Home.`, {
        code: "managed_record",
        hint: "Remove the domain from its project instead — Home deletes the record itself.",
      });
    }
    await client.deleteDnsRecordById(zoneId, recordId);
  } catch (err) {
    throw toServiceError(err);
  }
  await writeAudit(
    { userId: deps.userId ?? null, action: "cloudflare.record.delete", target: targetName, details: { zoneId, recordId } },
    db,
  );
}
