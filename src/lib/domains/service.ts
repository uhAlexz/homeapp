import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { and, asc, eq, inArray } from "drizzle-orm";
import { isMap, parseDocument } from "yaml";
import { z } from "zod";

import {
  cloudflareClientFor,
  CloudflareError,
  tunnelDnsTarget,
  type CloudflareClient,
  type TunnelIngressRule,
} from "@/lib/cloudflare";
import { applyPortBindings, ComposePortsError, isValidPort, readServicePorts, type ServicePortEntry } from "@/lib/compose/ports";
import type { ComposeRunner } from "@/lib/compose/runner";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { domains, integrations, projects, stacks, type Domain, type Integration, type Stack } from "@/lib/db/schema";
import { enqueueDeployment, toDeploymentView, type DeploymentView } from "@/lib/deploy/engine";
import { getDocker, type DockerClient } from "@/lib/docker";
import type { ContainerPort } from "@/lib/docker/types";
import { workloadKey } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { getIntegrationSecret } from "@/lib/integrations/service";
import { notify } from "@/lib/notifications/service";
import { resolveProject, updateStackCompose } from "@/lib/stacks/service";
import {
  findServeEntry,
  isSocketIntegration,
  removeServeEntry,
  serveKey,
  tailscaleClientFor,
  TailscaleError,
  upsertServeEntry,
  type TailscaleClient,
} from "@/lib/tailscale";
import type {
  DomainProvider,
  DomainProvidersStatus,
  DomainView,
  ProjectDomainsResponse,
} from "./types";

export type * from "./types";

/**
 * Domains: publish a stack service through Cloudflare Tunnel (public HTTPS),
 * Tailscale Serve (tailnet-only HTTPS) or a plain host port.
 *
 * Provider work is idempotent: the tunnel is ensured once per Cloudflare
 * integration (its id lives in the integration's `account` JSON, not a column),
 * one `home-cloudflared-<id8>` system container runs `cloudflared` per tunnel,
 * the ingress list is rebuilt from the `domains` table on every change, DNS is
 * a proxied CNAME to `<tunnelId>.cfargotunnel.com` and Tailscale edits go
 * through conditional (ETag) serve-config PUTs.
 */

/** Pinned cloudflared image for the tunnel connector. */
export const CLOUDFLARED_IMAGE = "cloudflare/cloudflared:2025.2.0";
const TUNNEL_NAME = "home";
const TAILSCALE_SERVE_PORT = 443;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const portNumber = z
  .number({ error: "Enter a port number." })
  .int("Use a whole number between 1 and 65535.")
  .min(1, "Use a port between 1 and 65535.")
  .max(65535, "Use a port between 1 and 65535.");

export const createDomainSchema = z.object({
  stackId: z.string().trim().min(1, "Pick a stack.").max(100),
  service: z.string().trim().min(1, "Pick a service.").max(100),
  containerPort: portNumber,
  provider: z.enum(["cloudflare", "tailscale", "port"]),
  hostname: z.string().trim().max(253).nullish(),
  hostPort: portNumber.nullish(),
  path: z.string().trim().max(200).nullish(),
  funnel: z.boolean().optional(),
  integrationId: z.string().trim().max(100).nullish(),
});

export const updateDomainSchema = z.object({
  path: z.string().trim().max(200).nullish(),
  hostPort: portNumber.nullish(),
  funnel: z.boolean().optional(),
});

export type CreateDomainInput = z.infer<typeof createDomainSchema>;
export type UpdateDomainInput = z.infer<typeof updateDomainSchema>;

export interface DomainDeps {
  db?: Db;
  docker?: DockerClient | null;
  runner?: ComposeRunner;
  dataDir?: string;
  /** Injectable provider clients (tests inject fakes; defaults pick demo in demo mode). */
  cloudflare?: (token: string, integration: Integration) => CloudflareClient;
  tailscale?: (integration: Integration) => TailscaleClient | null;
  userId?: string | null;
}

export interface DomainMutationResult {
  domain: DomainView;
  deployment: DeploymentView | null;
}

export interface DomainCheckResult {
  domain: DomainView;
  checks: Record<string, boolean | null>;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function safeDocker(): DockerClient | null {
  try {
    return getDocker();
  } catch {
    return null;
  }
}

function dockerFrom(deps: DomainDeps): DockerClient | null {
  return deps.docker === undefined ? safeDocker() : deps.docker;
}

function requireDocker(deps: DomainDeps): DockerClient {
  const docker = dockerFrom(deps);
  if (!docker) {
    throw new ServiceError(424, "Home can't reach Docker.", {
      code: "docker_unreachable",
      hint: "Check that the Docker socket is mounted and reachable, then try again.",
    });
  }
  return docker;
}

/** Wrap a Docker call so daemon errors surface as a readable 502. */
async function dockerCall<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ServiceError(502, `${what}: ${msg}`, {
      code: "docker_error",
      hint: "Check that Docker is running on the host and try again.",
    });
  }
}

/** System container that runs cloudflared for one tunnel. */
export function cloudflaredName(tunnelId: string): string {
  return `home-cloudflared-${tunnelId.slice(0, 8)}`;
}

const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeHostname(raw: string | null | undefined): string | null {
  const h = raw?.trim().toLowerCase().replace(/\.$/, "") ?? "";
  return h || null;
}

function requireHostname(raw: string | null | undefined): string {
  const h = normalizeHostname(raw);
  if (!h) {
    throw new ServiceError(400, "Enter a hostname.", {
      code: "invalid_hostname",
      field: "hostname",
      hint: "For example photos.example.com.",
    });
  }
  if (!HOSTNAME_RE.test(h)) {
    throw new ServiceError(400, `"${h}" isn't a valid hostname.`, {
      code: "invalid_hostname",
      field: "hostname",
      hint: "Use letters, numbers and dashes separated by dots, e.g. photos.example.com.",
    });
  }
  return h;
}

/** "/grafana" or null ("/" and "" normalize to null). */
export function normalizeDomainPath(raw: string | null | undefined): string | null {
  const p = raw?.trim() ?? "";
  if (!p || p === "/") return null;
  const withSlash = p.startsWith("/") ? p : `/${p}`;
  const trimmed = withSlash.length > 1 && withSlash.endsWith("/") ? withSlash.slice(0, -1) : withSlash;
  if (!/^\/[A-Za-z0-9\-._~/]*$/.test(trimmed) || trimmed.includes("..")) {
    throw new ServiceError(400, `"${p}" isn't a valid path.`, {
      code: "invalid_path",
      field: "path",
      hint: "Use a path like /grafana (letters, numbers, -._~/).",
    });
  }
  return trimmed;
}

function toServiceError(err: unknown): ServiceError {
  if (err instanceof ServiceError) return err;
  if (err instanceof CloudflareError || err instanceof TailscaleError) {
    return new ServiceError(err.status, err.message, { code: err.code, hint: err.hint });
  }
  if (err instanceof ComposePortsError) {
    return new ServiceError(400, err.message, { code: "invalid_compose", hint: err.hint });
  }
  if (err instanceof Error) return new ServiceError(502, err.message, { code: "provider_error" });
  return new ServiceError(502, "The provider request failed.", { code: "provider_error" });
}

// ---------------------------------------------------------------------------
// Stack + compose helpers
// ---------------------------------------------------------------------------

async function getDomainOr404(db: Db, id: string): Promise<Domain> {
  const rows = await db.select().from(domains).where(eq(domains.id, id)).limit(1);
  if (!rows[0]) {
    throw new ServiceError(404, "Domain not found.", { code: "not_found", hint: "It may have been removed. Reload the page." });
  }
  return rows[0];
}

async function getStack(db: Db, id: string): Promise<Stack | null> {
  const rows = await db.select().from(stacks).where(eq(stacks.id, id)).limit(1);
  return rows[0] ?? null;
}

async function assertStackInProject(db: Db, projectId: string, stackId: string): Promise<Stack> {
  const rows = await db
    .select()
    .from(stacks)
    .where(and(eq(stacks.id, stackId), eq(stacks.projectId, projectId)))
    .limit(1);
  if (!rows[0]) {
    throw new ServiceError(400, "That stack doesn't belong to this project.", {
      code: "invalid_stack",
      field: "stackId",
      hint: "Pick one of the project's stacks.",
    });
  }
  return rows[0];
}

async function readStackComposeText(stack: Stack): Promise<string> {
  if (!stack.composePath) {
    throw new ServiceError(400, "This stack has no compose file.", {
      code: "no_compose_file",
      hint: "Point the stack at its compose file (Advanced tab) or deploy it first.",
    });
  }
  const content = await fs.readFile(stack.composePath, "utf8").catch(() => null);
  if (content === null) {
    throw new ServiceError(400, `The compose file ${stack.composePath} was not found.`, {
      code: "file_missing",
      hint: "Check that the file still exists.",
    });
  }
  return content;
}

interface ResolvedService {
  name: string;
  ports: ServicePortEntry[];
  hostNetwork: boolean;
}

/** The service's declared ports from the stack's compose file (tolerant read). */
async function resolveStackService(stack: Stack, service: string): Promise<ResolvedService> {
  const content = await readStackComposeText(stack);
  let services;
  try {
    services = readServicePorts(content);
  } catch (err) {
    if (err instanceof ComposePortsError) {
      throw new ServiceError(400, `The compose file can't be read: ${err.message}`, {
        code: "invalid_compose",
        hint: "Fix the compose file in the Advanced tab, then try again.",
      });
    }
    throw err;
  }
  const svc = services.find((s) => s.name === service);
  if (!svc) {
    throw new ServiceError(400, `Service "${service}" isn't in ${stack.name}'s compose file.`, {
      code: "invalid_service",
      field: "service",
      hint: `Pick one of: ${services.map((s) => s.name).join(", ") || "(none declared)"}.`,
    });
  }
  return svc;
}

/** `container_name` from the compose file (uninterpolated `${VAR}` values are ignored). */
function composeContainerName(compose: string, service: string): string | null {
  try {
    const doc = parseDocument(compose);
    const svc = doc.getIn(["services", service], true);
    if (!isMap(svc)) return null;
    const v = svc.get("container_name");
    if (typeof v === "string" && v && !v.includes("${")) return v;
    return null;
  } catch {
    return null;
  }
}

/** The container name Cloudflare routes to: container_name, else `<composeProject>-<service>-1`. */
async function serviceContainerName(stack: Stack, service: string): Promise<string> {
  const content = await readStackComposeText(stack).catch(() => null);
  if (content) {
    const named = composeContainerName(content, service);
    if (named) return named;
  }
  return `${stack.composeProject}-${service}-1`;
}

/** `http://<containerName>:<containerPort>` for a domain's ingress rule; null when unresolvable. */
async function ingressServiceFor(db: Db, domain: Domain): Promise<string | null> {
  const stack = await getStack(db, domain.stackId);
  if (!stack) return null;
  const name = await serviceContainerName(stack, domain.service);
  return `http://${name}:${domain.containerPort}`;
}

/** The port a service already publishes for `containerPort` (compose `ports:`). */
function declaredPublished(svc: ResolvedService, containerPort: number): number | null {
  const entry = svc.ports.find((p) => !p.range && p.target === containerPort && p.protocol === "tcp" && p.published);
  return entry?.published ?? null;
}

// ---------------------------------------------------------------------------
// Integration helpers
// ---------------------------------------------------------------------------

async function updateIntegrationAccount(db: Db, id: string, patch: Record<string, unknown>): Promise<void> {
  const rows = await db.select().from(integrations).where(eq(integrations.id, id)).limit(1);
  const row = rows[0];
  if (!row) return;
  await db
    .update(integrations)
    .set({ account: { ...(row.account ?? {}), ...patch }, updatedAt: new Date() })
    .where(eq(integrations.id, id));
}

const PROVIDER_LABEL: Record<DomainProvider, string> = {
  cloudflare: "Cloudflare",
  tailscale: "Tailscale",
  port: "Host port",
};

async function pickIntegration(
  db: Db,
  kind: "cloudflare" | "tailscale",
  requestedId: string | null | undefined,
): Promise<Integration> {
  if (requestedId) {
    const rows = await db.select().from(integrations).where(eq(integrations.id, requestedId)).limit(1);
    const row = rows[0];
    if (!row) throw new ServiceError(404, "Integration not found.", { code: "not_found" });
    if (row.kind !== kind) {
      throw new ServiceError(400, `That integration isn't a ${PROVIDER_LABEL[kind]} account.`, {
        code: "invalid_integration",
        field: "integrationId",
      });
    }
    return row;
  }
  const rows = await db.select().from(integrations).where(eq(integrations.kind, kind)).orderBy(asc(integrations.createdAt));
  if (rows.length === 0) {
    throw new ServiceError(400, `Connect ${PROVIDER_LABEL[kind]} first.`, {
      code: "integration_required",
      field: "integrationId",
      hint: `Go to Settings › Integrations and connect ${PROVIDER_LABEL[kind]}, then add the domain.`,
    });
  }
  if (kind === "tailscale") {
    // Only socket-mode integrations can manage `tailscale serve`.
    const socket = rows.find((r) => isSocketIntegration(r));
    if (socket) return socket;
    return rows[0];
  }
  return rows.find((r) => r.status === "ok") ?? rows[0];
}

function accountLabelOf(account: Record<string, unknown> | null): string | null {
  if (!account) return null;
  for (const k of ["name", "login", "email", "tailnet", "accountName"]) {
    const v = account[k];
    if (typeof v === "string" && v) return v;
  }
  return null;
}

function accountString(account: Record<string, unknown> | null, key: string): string | null {
  const v = account?.[key];
  return typeof v === "string" && v ? v : null;
}

// ---------------------------------------------------------------------------
// Duplicate checks
// ---------------------------------------------------------------------------

async function assertNoDuplicate(
  db: Db,
  target: { provider: DomainProvider; hostname: string | null; path: string | null; hostPort: number | null },
): Promise<void> {
  const all = await db.select().from(domains);
  for (const d of all) {
    if (target.provider === "cloudflare" && target.hostname && d.hostname === target.hostname) {
      throw new ServiceError(409, `${target.hostname} is already used by another domain.`, {
        code: "duplicate_hostname",
        field: "hostname",
        hint: "Edit or remove the existing domain instead.",
      });
    }
    if (
      target.provider === "tailscale" &&
      d.provider === "tailscale" &&
      d.hostname === target.hostname &&
      (d.path ?? "/") === (target.path ?? "/")
    ) {
      throw new ServiceError(409, `Tailscale already serves ${target.hostname}${target.path ?? ""} for another service.`, {
        code: "duplicate_hostname",
        hint: "Pick another path, or remove the existing entry.",
      });
    }
    if (target.provider === "port" && d.provider === "port" && d.hostPort === target.hostPort) {
      throw new ServiceError(409, `Host port ${target.hostPort} is already assigned to another domain.`, {
        code: "port_in_use",
        field: "hostPort",
        hint: "Pick another host port.",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Publishing helper (managed compose edit + redeploy)
// ---------------------------------------------------------------------------

/**
 * Write `<hostPort>:<containerPort>` (or remove it when hostPort is null) into
 * the stack's compose file and redeploy. Returns the deployment, or null when
 * the compose already said so. Throws for local stacks.
 */
async function publishHostPort(
  args: {
    stack: Stack;
    service: string;
    containerPort: number;
    /** The host port to publish; null removes the binding. */
    hostPort: number | null;
    action: "publish" | "unpublish";
  },
  deps: DomainDeps,
  db: Db,
): Promise<DeploymentView | null> {
  const { stack } = args;
  if (!stack.managed) {
    throw new ServiceError(400, `Home can't ${args.action === "publish" ? "publish" : "unpublish"} a port on this stack.`, {
      code: "unmanaged_stack",
      hint: "Edit the compose file yourself, or recreate the stack inside Home so it manages the file.",
    });
  }
  const content = await readStackComposeText(stack);
  let next: string;
  try {
    next = applyPortBindings(content, [
      { service: args.service, target: args.containerPort, protocol: "tcp", hostPort: args.hostPort },
    ]);
  } catch (err) {
    if (err instanceof ComposePortsError) {
      throw new ServiceError(400, err.message, { code: "invalid_compose", hint: err.hint, field: "hostPort" });
    }
    throw err;
  }
  if (next === content) return null;
  await updateStackCompose(stack.id, next, { db, dataDir: deps.dataDir, userId: deps.userId });
  const deployment = await enqueueDeployment(
    {
      stackId: stack.id,
      trigger: "manual",
      action: "redeploy",
      meta: {
        summary:
          args.action === "publish"
            ? `Published port ${args.hostPort}`
            : `Unpublished port ${args.containerPort}`,
      },
    },
    { db, runner: deps.runner, docker: deps.docker ?? undefined, dataDir: deps.dataDir },
  );
  return toDeploymentView(deployment);
}

// ---------------------------------------------------------------------------
// Cloudflare ingress rebuild
// ---------------------------------------------------------------------------

/** Ingress rules for every active Cloudflare domain of one integration (+ extras). */
export async function cloudflareIngress(
  db: Db,
  integrationId: string,
  opts: { extra?: TunnelIngressRule[]; excludeDomainIds?: string[] } = {},
): Promise<TunnelIngressRule[]> {
  const exclude = new Set(opts.excludeDomainIds ?? []);
  const rows = await db
    .select()
    .from(domains)
    .where(and(eq(domains.provider, "cloudflare"), eq(domains.integrationId, integrationId), eq(domains.status, "active")));
  const rules: TunnelIngressRule[] = [];
  for (const d of rows) {
    if (exclude.has(d.id) || !d.hostname) continue;
    const service = await ingressServiceFor(db, d);
    if (!service) continue;
    rules.push({ hostname: d.hostname, service, ...(d.path ? { path: d.path } : {}) });
  }
  rules.push(...(opts.extra ?? []));
  // First match wins in cloudflared: longer paths before pathless/suffix rules.
  rules.sort(
    (a, b) => (a.hostname ?? "").localeCompare(b.hostname ?? "") || (b.path?.length ?? 0) - (a.path?.length ?? 0),
  );
  return rules;
}

/**
 * Rebuild an integration's tunnel ingress from the domains table. Called on
 * every create/delete/path change; also exported for startup recovery.
 */
export async function reconcileCloudflareTunnel(
  integrationId: string,
  deps: DomainDeps = {},
): Promise<{ tunnelId: string; rules: number }> {
  const db = deps.db ?? getDb();
  const { integration, token } = await getIntegrationSecret(integrationId, db);
  const tunnelId = accountString(integration.account, "tunnelId");
  const accountId = accountString(integration.account, "accountId") ?? accountString(integration.account, "id");
  if (!token || !tunnelId || !accountId) {
    throw new ServiceError(400, "The Cloudflare integration has no tunnel yet.", {
      code: "tunnel_missing",
      hint: "Add a Cloudflare domain; Home creates the tunnel on first use.",
    });
  }
  const client = (deps.cloudflare ?? ((t) => cloudflareClientFor(t)))(token, integration);
  const rules = await cloudflareIngress(db, integrationId);
  try {
    await client.putTunnelConfig(accountId, tunnelId, [...rules, { service: "http_status:404" }]);
  } catch (err) {
    throw toServiceError(err);
  }
  return { tunnelId, rules: rules.length };
}

/**
 * Startup recovery: reconcile every Cloudflare integration that has a tunnel.
 * Errors are logged, never thrown — a bad token must not block boot.
 */
export async function reconcileAllCloudflareTunnels(deps: DomainDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  const rows = await db.select().from(integrations).where(eq(integrations.kind, "cloudflare"));
  for (const row of rows) {
    if (!accountString(row.account, "tunnelId")) continue;
    try {
      await reconcileCloudflareTunnel(row.id, { ...deps, db });
    } catch (err) {
      console.error(`home: could not reconcile Cloudflare tunnel for ${row.name}`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function domainUrl(d: Pick<Domain, "provider" | "hostname" | "path">): string | null {
  if (d.provider === "cloudflare" || d.provider === "tailscale") {
    return d.hostname ? `https://${d.hostname}${d.path ?? ""}` : null;
  }
  return null;
}

function toDomainView(
  d: Domain,
  ctx: { stackName: string | null; projectId: string | null; integrationName: string | null; funnel: boolean | null },
): DomainView {
  return {
    id: d.id,
    projectId: ctx.projectId ?? "",
    stackId: d.stackId,
    stackName: ctx.stackName,
    provider: d.provider,
    service: d.service,
    containerPort: d.containerPort,
    hostname: d.hostname,
    hostPort: d.hostPort,
    path: d.path,
    funnel: ctx.funnel,
    integrationId: d.integrationId,
    integrationName: ctx.integrationName,
    status: d.status,
    lastError: d.lastError,
    url: domainUrl(d),
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
  };
}

interface ViewContext {
  stacks: Map<string, Stack>;
  integrations: Map<string, Integration>;
  funnel: Map<string, boolean | null>;
}

async function loadViewContext(db: Db, rows: Domain[], deps: DomainDeps): Promise<ViewContext> {
  const stackIds = [...new Set(rows.map((r) => r.stackId))];
  const integIds = [...new Set(rows.map((r) => r.integrationId).filter((x): x is string => !!x))];
  const [stackRows, integRows] = await Promise.all([
    stackIds.length ? db.select().from(stacks).where(inArray(stacks.id, stackIds)) : Promise.resolve([] as Stack[]),
    integIds.length ? db.select().from(integrations).where(inArray(integrations.id, integIds)) : Promise.resolve([] as Integration[]),
  ]);
  const ctx: ViewContext = {
    stacks: new Map(stackRows.map((s) => [s.id, s])),
    integrations: new Map(integRows.map((i) => [i.id, i])),
    funnel: new Map(),
  };
  // One serve-config read per socket integration covers all its tailscale domains.
  const tsRows = rows.filter((r) => r.provider === "tailscale" && r.integrationId);
  const byIntegration = new Map<string, Domain[]>();
  for (const r of tsRows) {
    const list = byIntegration.get(r.integrationId!) ?? [];
    list.push(r);
    byIntegration.set(r.integrationId!, list);
  }
  for (const [integId, group] of byIntegration) {
    const integ = ctx.integrations.get(integId);
    const client = integ ? (deps.tailscale ?? tailscaleClientFor)(integ) : null;
    if (!client) {
      for (const r of group) ctx.funnel.set(r.id, null);
      continue;
    }
    try {
      const { config } = await client.getServeConfig();
      for (const r of group) {
        const entry = findServeEntry(config, serveKey(r.hostname ?? "", TAILSCALE_SERVE_PORT), r.path ?? "/");
        ctx.funnel.set(r.id, entry?.funnel ?? null);
      }
    } catch {
      for (const r of group) ctx.funnel.set(r.id, null);
    }
  }
  return ctx;
}

async function viewOf(db: Db, row: Domain, deps: DomainDeps): Promise<DomainView> {
  const ctx = await loadViewContext(db, [row], deps);
  const stack = ctx.stacks.get(row.stackId);
  const integ = row.integrationId ? ctx.integrations.get(row.integrationId) : undefined;
  return toDomainView(row, {
    stackName: stack?.name ?? null,
    projectId: stack?.projectId ?? null,
    integrationName: integ?.name ?? null,
    funnel: ctx.funnel.get(row.id) ?? (row.provider === "tailscale" ? null : null),
  });
}

// ---------------------------------------------------------------------------
// Provider status (GET /api/projects/[id]/domains)
// ---------------------------------------------------------------------------

export async function domainProviderStatus(deps: DomainDeps = {}): Promise<DomainProvidersStatus> {
  const db = deps.db ?? getDb();
  const docker = dockerFrom(deps);
  const rows = await db
    .select()
    .from(integrations)
    .where(inArray(integrations.kind, ["cloudflare", "tailscale"]));

  const cloudflare: DomainProvidersStatus["cloudflare"] = {
    state: "none",
    integrationId: null,
    name: null,
    accountLabel: null,
    tunnelId: null,
    tunnelName: null,
    connectorRunning: null,
    zones: [],
  };
  const cf = rows.filter((r) => r.kind === "cloudflare");
  if (cf.length > 0) {
    const primary = cf.find((r) => r.status === "ok") ?? cf[0];
    cloudflare.state = primary.status === "ok" ? "connected" : "error";
    cloudflare.integrationId = primary.id;
    cloudflare.name = primary.name;
    cloudflare.accountLabel = accountLabelOf(primary.account);
    cloudflare.tunnelId = accountString(primary.account, "tunnelId");
    cloudflare.tunnelName = accountString(primary.account, "tunnelName");
    try {
      const { token } = await getIntegrationSecret(primary.id, db);
      if (token) {
        const client = (deps.cloudflare ?? ((t) => cloudflareClientFor(t)))(token, primary);
        cloudflare.zones = (await client.listZones()).map((z) => ({ id: z.id, name: z.name }));
      }
    } catch {
      // Zones are a suggestion convenience; never break the tab over them.
    }
  }
  if (docker) {
    try {
      const containers = await docker.listContainers();
      cloudflare.connectorRunning = containers.some(
        (c) => c.name.startsWith("home-cloudflared") && c.state === "running",
      );
    } catch {
      cloudflare.connectorRunning = null;
    }
  }

  const tailscale: DomainProvidersStatus["tailscale"] = {
    state: "none",
    integrationId: null,
    name: null,
    mode: null,
    dnsName: null,
    tailnet: null,
  };
  const ts = rows.filter((r) => r.kind === "tailscale");
  if (ts.length > 0) {
    const primary = ts.find((r) => isSocketIntegration(r) && r.status === "ok") ?? ts[0];
    tailscale.state = primary.status === "ok" ? "connected" : "error";
    tailscale.integrationId = primary.id;
    tailscale.name = primary.name;
    tailscale.mode = isSocketIntegration(primary) ? "socket" : "apikey";
    tailscale.tailnet = accountString(primary.account, "tailnet");
    tailscale.dnsName = accountString(primary.account, "dnsName");
    const client = (deps.tailscale ?? tailscaleClientFor)(primary);
    if (client) {
      try {
        const status = await client.status();
        tailscale.dnsName = status.dnsName ?? tailscale.dnsName;
        tailscale.tailnet = status.tailnet ?? tailscale.tailnet;
      } catch {
        // Keep the account values; the create flow reports the real error.
      }
    }
  }

  let dockerReachable = false;
  if (docker) {
    try {
      dockerReachable = await docker.ping();
    } catch {
      dockerReachable = false;
    }
  }

  return {
    cloudflare,
    tailscale,
    host: { detected: dockerReachable, hostname: null },
  };
}

export async function listProjectDomains(projectIdOrSlug: string, deps: DomainDeps = {}): Promise<ProjectDomainsResponse> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(projectIdOrSlug, db);
  const stackRows = await db.select().from(stacks).where(eq(stacks.projectId, project.id));
  const stackIds = stackRows.map((s) => s.id);
  const rows = stackIds.length
    ? await db.select().from(domains).where(inArray(domains.stackId, stackIds)).orderBy(asc(domains.createdAt))
    : [];
  const [ctx, providers] = await Promise.all([
    loadViewContext(db, rows, deps),
    domainProviderStatus({ ...deps, db }),
  ]);
  const views = rows.map((r) =>
    toDomainView(r, {
      stackName: ctx.stacks.get(r.stackId)?.name ?? null,
      projectId: ctx.stacks.get(r.stackId)?.projectId ?? project.id,
      integrationName: r.integrationId ? (ctx.integrations.get(r.integrationId)?.name ?? null) : null,
      funnel: ctx.funnel.get(r.id) ?? null,
    }),
  );
  return { domains: views, providers };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/** Host ports published by containers outside `composeProject`. */
async function usedPortsElsewhere(docker: DockerClient, composeProject: string): Promise<Map<number, string>> {
  const used = new Map<number, string>();
  for (const c of await dockerCall("Could not list containers", () => docker.listContainers())) {
    if (workloadKey(c) === composeProject) continue;
    for (const p of c.ports ?? []) {
      if (p.publicPort && p.type === "tcp" && !used.has(p.publicPort)) used.set(p.publicPort, c.name);
    }
  }
  return used;
}

/**
 * Other port/tailscale domains bound to the same (service, containerPort).
 * Compose publishes a container port on exactly one host port — a publish for
 * a different host port rewrites the single binding and silently breaks any
 * domain pointing at it.
 */
async function siblingBindDomains(
  db: Db,
  stackId: string,
  service: string,
  containerPort: number,
  excludeId?: string,
): Promise<Domain[]> {
  const rows = await db
    .select()
    .from(domains)
    .where(and(eq(domains.stackId, stackId), eq(domains.service, service), eq(domains.containerPort, containerPort)));
  return rows.filter((r) => (r.provider === "port" || r.provider === "tailscale") && r.id !== excludeId);
}

async function assertContainerPortBindable(
  db: Db,
  args: { stackId: string; service: string; containerPort: number; hostPort: number; excludeId?: string },
): Promise<void> {
  const clash = (await siblingBindDomains(db, args.stackId, args.service, args.containerPort, args.excludeId)).find(
    (r) => r.hostPort !== null && r.hostPort !== args.hostPort,
  );
  if (clash) {
    throw new ServiceError(409, `Port ${args.containerPort} of "${args.service}" is already published on host port ${clash.hostPort}.`, {
      code: "container_port_in_use",
      field: "hostPort",
      hint: "A container port publishes on one host port. Remove that domain, or reuse its host port.",
    });
  }
}

async function assertHostPortFree(docker: DockerClient, stack: Stack, hostPort: number): Promise<void> {
  const used = await usedPortsElsewhere(docker, stack.composeProject);
  const owner = used.get(hostPort);
  if (owner) {
    throw new ServiceError(409, `Port ${hostPort} is already used by ${owner}.`, {
      code: "port_in_use",
      field: "hostPort",
      hint: "Pick another host port.",
    });
  }
}

export async function createDomain(
  projectIdOrSlug: string,
  input: CreateDomainInput,
  deps: DomainDeps = {},
): Promise<DomainMutationResult> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(projectIdOrSlug, db);
  const stack = await assertStackInProject(db, project.id, input.stackId);
  const svc = await resolveStackService(stack, input.service);
  const path = normalizeDomainPath(input.path);
  const docker = requireDocker(deps);

  let result: DomainMutationResult;
  try {
    if (input.provider === "port") {
      result = await createPortDomain(project.id, stack, svc, input, path, deps, db, docker);
    } else if (input.provider === "cloudflare") {
      result = await createCloudflareDomain(project.id, stack, svc, input, path, deps, db, docker);
    } else {
      result = await createTailscaleDomain(project.id, stack, svc, input, path, deps, db, docker);
    }
  } catch (err) {
    throw toServiceError(err);
  }
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "domain.create",
      target: result.domain.hostname ?? `${stack.name}:${result.domain.hostPort}`,
      details: {
        id: result.domain.id,
        provider: input.provider,
        projectId: project.id,
        stackId: stack.id,
        service: input.service,
        containerPort: input.containerPort,
        hostname: result.domain.hostname,
        hostPort: result.domain.hostPort,
        path,
        ...(input.funnel !== undefined ? { funnel: input.funnel } : {}),
        integrationId: result.domain.integrationId,
      },
    },
    db,
  );
  return result;
}

async function insertDomain(db: Db, row: Omit<Domain, "id" | "createdAt" | "updatedAt">): Promise<Domain> {
  const now = new Date();
  const domain: Domain = { id: randomUUID(), createdAt: now, updatedAt: now, ...row };
  await db.insert(domains).values(domain);
  return domain;
}

// ---------------------------------------------------------------------------
// Create: host port
// ---------------------------------------------------------------------------

async function createPortDomain(
  _projectId: string,
  stack: Stack,
  svc: ResolvedService,
  input: CreateDomainInput,
  path: string | null,
  deps: DomainDeps,
  db: Db,
  docker: DockerClient,
): Promise<DomainMutationResult> {
  if (!input.hostPort) {
    throw new ServiceError(400, "Pick a host port to publish.", {
      code: "invalid_request",
      field: "hostPort",
      hint: `The service's port ${input.containerPort} will be reachable on it.`,
    });
  }
  if (svc.hostNetwork) {
    throw new ServiceError(400, `Service "${input.service}" uses host networking, so its ports are already on the host.`, {
      code: "host_network",
      hint: "There's nothing to publish — open the port directly.",
    });
  }
  await assertNoDuplicate(db, { provider: "port", hostname: null, path: null, hostPort: input.hostPort });
  await assertHostPortFree(docker, stack, input.hostPort);
  await assertContainerPortBindable(db, {
    stackId: stack.id,
    service: input.service,
    containerPort: input.containerPort,
    hostPort: input.hostPort,
  });
  const declared = declaredPublished(svc, input.containerPort);
  const deployment =
    declared === input.hostPort
      ? null
      : await publishHostPort(
          { stack, service: input.service, containerPort: input.containerPort, hostPort: input.hostPort, action: "publish" },
          deps,
          db,
        );
  const row = await insertDomain(db, {
    stackId: stack.id,
    service: input.service,
    containerPort: input.containerPort,
    provider: "port",
    hostname: null,
    hostPort: input.hostPort,
    path,
    integrationId: null,
    status: deployment ? "pending" : "active",
    lastError: deployment ? "Waiting for the redeploy to publish the port." : null,
  });
  return { domain: await viewOf(db, row, deps), deployment };
}

// ---------------------------------------------------------------------------
// Create: Cloudflare Tunnel
// ---------------------------------------------------------------------------

async function createCloudflareDomain(
  _projectId: string,
  stack: Stack,
  svc: ResolvedService,
  input: CreateDomainInput,
  path: string | null,
  deps: DomainDeps,
  db: Db,
  docker: DockerClient,
): Promise<DomainMutationResult> {
  const hostname = requireHostname(input.hostname);
  void svc; // service existence already validated; ports aren't needed for a tunnel
  await assertNoDuplicate(db, { provider: "cloudflare", hostname, path, hostPort: null });

  const integration = await pickIntegration(db, "cloudflare", input.integrationId);
  const { integration: integ, token } = await getIntegrationSecret(integration.id, db);
  if (!token) {
    throw new ServiceError(400, "The Cloudflare integration has no API token.", {
      code: "bad_token",
      hint: "Reconnect Cloudflare on Settings › Integrations.",
    });
  }
  const client = (deps.cloudflare ?? ((t) => cloudflareClientFor(t)))(token, integ);

  // Zone: longest-suffix match; list once for the error hint.
  const zones = await client.listZones();
  const h = hostname.toLowerCase();
  let zone = null as { id: string; name: string } | null;
  for (const z of zones) {
    const name = z.name.toLowerCase();
    if ((h === name || h.endsWith(`.${name}`)) && (!zone || name.length > zone.name.length)) zone = z;
  }
  if (!zone) {
    throw new ServiceError(404, `No Cloudflare zone covers ${hostname}.`, {
      code: "zone_not_found",
      field: "hostname",
      hint: zones.length
        ? `Use a hostname under one of your zones: ${zones.map((z) => z.name).join(", ")} — or add the domain to your Cloudflare account first.`
        : `Add the domain to your Cloudflare account first, then reconnect the integration.`,
    });
  }

  const accountId =
    accountString(integ.account, "accountId") ??
    (Array.isArray(integ.account?.accounts) && integ.account.accounts.length > 0
      ? accountString(integ.account.accounts[0] as Record<string, unknown>, "id")
      : null);
  if (!accountId) {
    throw new ServiceError(400, "The Cloudflare integration is missing its account id.", {
      code: "invalid_integration",
      hint: "Reconnect Cloudflare on Settings › Integrations so the account details refresh.",
    });
  }

  // Tunnel: reuse the id stored in the integration's account JSON, else find/create "home".
  const tunnel = await client.ensureTunnel(accountId, TUNNEL_NAME, {
    existingId: accountString(integ.account, "tunnelId"),
  });
  if (tunnel.id !== accountString(integ.account, "tunnelId") || !accountString(integ.account, "tunnelName")) {
    await updateIntegrationAccount(db, integ.id, { tunnelId: tunnel.id, tunnelName: tunnel.name, accountId });
  }
  const tunnelToken = await client.getTunnelToken(accountId, tunnel.id);

  // The connector joins the stack's compose network — it must exist, i.e. the stack was deployed.
  const network = `${stack.composeProject}_default`;
  const networks = await dockerCall("Could not list Docker networks", () => docker.listNetworks());
  if (!networks.some((n) => n.name === network)) {
    throw new ServiceError(409, `The Docker network ${network} doesn't exist yet.`, {
      code: "network_missing",
      hint: `Deploy ${stack.name} first so its compose network exists, then add the domain.`,
    });
  }

  const connector = cloudflaredName(tunnel.id);
  await dockerCall("Could not start the Cloudflare connector", () =>
    docker.ensureSystemContainer({
      name: connector,
      image: CLOUDFLARED_IMAGE,
      cmd: ["tunnel", "--no-autoupdate", "run"],
      env: { TUNNEL_TOKEN: tunnelToken },
      labels: { "home.role": "cloudflared", "home.tunnel-id": tunnel.id, "home.integration-id": integ.id },
      restartPolicy: "unless-stopped",
    }),
  );
  try {
    await docker.connectNetwork(network, connector);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ServiceError(502, `Could not connect the tunnel to ${network}: ${msg}`, {
      code: "docker_error",
      hint: `Check that the ${stack.name} stack is deployed, then try again.`,
    });
  }

  await client.upsertDnsRecord(zone.id, hostname, tunnelDnsTarget(tunnel.id));

  const service = `http://${await serviceContainerName(stack, input.service)}:${input.containerPort}`;
  const ingress = await cloudflareIngress(db, integ.id, {
    extra: [{ hostname, service, ...(path ? { path } : {}) }],
  });
  await client.putTunnelConfig(accountId, tunnel.id, [...ingress, { service: "http_status:404" }]);

  const row = await insertDomain(db, {
    stackId: stack.id,
    service: input.service,
    containerPort: input.containerPort,
    provider: "cloudflare",
    hostname,
    hostPort: null,
    path,
    integrationId: integ.id,
    status: "active",
    lastError: null,
  });
  return { domain: await viewOf(db, row, deps), deployment: null };
}

// ---------------------------------------------------------------------------
// Create: Tailscale Serve
// ---------------------------------------------------------------------------

async function createTailscaleDomain(
  _projectId: string,
  stack: Stack,
  svc: ResolvedService,
  input: CreateDomainInput,
  path: string | null,
  deps: DomainDeps,
  db: Db,
  docker: DockerClient,
): Promise<DomainMutationResult> {
  const integration = await pickIntegration(db, "tailscale", input.integrationId);
  const client = (deps.tailscale ?? tailscaleClientFor)(integration);
  if (!client) {
    throw new ServiceError(400, "Tailscale Serve needs the local tailscaled socket.", {
      code: "socket_required",
      hint: "This integration uses an API key, which can't manage serve. Reconnect Tailscale on Settings › Integrations in socket mode (it detects /var/run/tailscale/tailscaled.sock automatically).",
    });
  }
  const status = await client.status();
  const hostname = status.dnsName;
  if (!hostname) {
    throw new ServiceError(502, "Tailscale didn't report this machine's DNS name.", {
      code: "provider_error",
      hint: "Check that MagicDNS is enabled on the tailnet and try again.",
    });
  }
  await assertNoDuplicate(db, { provider: "tailscale", hostname, path, hostPort: null });

  // Serve forwards to a published host port: reuse the declared one or publish.
  const declared = declaredPublished(svc, input.containerPort);
  let hostPort = input.hostPort ?? declared;
  let deployment: DeploymentView | null = null;
  if (input.hostPort && input.hostPort !== declared) {
    await assertHostPortFree(docker, stack, input.hostPort);
    await assertContainerPortBindable(db, {
      stackId: stack.id,
      service: input.service,
      containerPort: input.containerPort,
      hostPort: input.hostPort,
    });
    deployment = await publishHostPort(
      { stack, service: input.service, containerPort: input.containerPort, hostPort: input.hostPort, action: "publish" },
      deps,
      db,
    );
    hostPort = input.hostPort;
  }
  if (!hostPort) {
    throw new ServiceError(400, `Tailscale Serve forwards to a host port, but ${input.service}:${input.containerPort} isn't published.`, {
      code: "host_port_required",
      field: "hostPort",
      hint: "Give a host port to publish it on (Home adds it to the compose file and redeploys).",
    });
  }

  const key = serveKey(hostname, TAILSCALE_SERVE_PORT);
  const { etag, config } = await client.getServeConfig();
  const next = upsertServeEntry(config, {
    key,
    path: path ?? "/",
    proxy: `http://127.0.0.1:${hostPort}`,
    funnel: input.funnel === true,
  });
  await client.putServeConfig(next, { etag });

  const row = await insertDomain(db, {
    stackId: stack.id,
    service: input.service,
    containerPort: input.containerPort,
    provider: "tailscale",
    hostname,
    hostPort,
    path,
    integrationId: integration.id,
    status: deployment ? "pending" : "active",
    lastError: deployment ? "Waiting for the redeploy to publish the port." : null,
  });
  return { domain: await viewOf(db, row, deps), deployment };
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateDomain(
  id: string,
  patch: UpdateDomainInput,
  deps: DomainDeps = {},
): Promise<DomainMutationResult> {
  const db = deps.db ?? getDb();
  const row = await getDomainOr404(db, id);
  const stack = await getStack(db, row.stackId);
  const nextPath = patch.path !== undefined ? normalizeDomainPath(patch.path) : row.path;
  const set: Partial<Domain> = { updatedAt: new Date() };
  let deployment: DeploymentView | null = null;

  if (patch.funnel !== undefined && row.provider !== "tailscale") {
    throw new ServiceError(400, "Only Tailscale domains can use Funnel.", { code: "invalid_request", field: "funnel" });
  }
  if (patch.hostPort !== undefined && patch.hostPort !== null && row.provider === "cloudflare") {
    throw new ServiceError(400, "Cloudflare domains don't publish host ports.", { code: "invalid_request", field: "hostPort" });
  }

  if (row.provider === "port") {
    if (patch.hostPort !== undefined && patch.hostPort !== row.hostPort) {
      if (!patch.hostPort) {
        throw new ServiceError(400, "A host port domain needs a host port.", { code: "invalid_request", field: "hostPort" });
      }
      if (!stack) throw new ServiceError(404, "Stack not found.", { code: "not_found" });
      const docker = requireDocker(deps);
      await assertHostPortFree(docker, stack, patch.hostPort);
      await assertContainerPortBindable(db, {
        stackId: stack.id,
        service: row.service,
        containerPort: row.containerPort,
        hostPort: patch.hostPort,
        excludeId: row.id,
      });
      deployment = await publishHostPort(
        { stack, service: row.service, containerPort: row.containerPort, hostPort: patch.hostPort, action: "publish" },
        deps,
        db,
      );
      set.hostPort = patch.hostPort;
      set.status = deployment ? "pending" : "active";
      set.lastError = deployment ? "Waiting for the redeploy to publish the port." : null;
    }
    if (patch.path !== undefined) set.path = nextPath;
  } else if (row.provider === "tailscale") {
    const integration = row.integrationId ? (await getIntegrationSecret(row.integrationId, db)).integration : null;
    if (!integration) {
      throw new ServiceError(400, "The Tailscale integration this domain used is gone.", {
        code: "integration_required",
        hint: "Reconnect Tailscale, or remove the domain.",
      });
    }
    const client = (deps.tailscale ?? tailscaleClientFor)(integration);
    if (!client) {
      throw new ServiceError(400, "Tailscale Serve needs the local tailscaled socket.", { code: "socket_required" });
    }
    let targetPort = row.hostPort;
    if (patch.hostPort !== undefined && patch.hostPort !== null && patch.hostPort !== row.hostPort) {
      if (!stack) throw new ServiceError(404, "Stack not found.", { code: "not_found" });
      const docker = requireDocker(deps);
      const svc = await resolveStackService(stack, row.service);
      const declared = declaredPublished(svc, row.containerPort);
      if (patch.hostPort !== declared) {
        await assertHostPortFree(docker, stack, patch.hostPort);
        await assertContainerPortBindable(db, {
          stackId: stack.id,
          service: row.service,
          containerPort: row.containerPort,
          hostPort: patch.hostPort,
          excludeId: row.id,
        });
        deployment = await publishHostPort(
          { stack, service: row.service, containerPort: row.containerPort, hostPort: patch.hostPort, action: "publish" },
          deps,
          db,
        );
      }
      targetPort = patch.hostPort;
      set.hostPort = patch.hostPort;
      set.status = deployment ? "pending" : row.status;
    }
    // Rewrite the serve entry when the path, target or funnel flag changed.
    const funnelChanged = patch.funnel !== undefined;
    const pathChanged = patch.path !== undefined && nextPath !== row.path;
    if (pathChanged || funnelChanged || targetPort !== row.hostPort) {
      const key = serveKey(row.hostname ?? "", TAILSCALE_SERVE_PORT);
      const { etag, config } = await client.getServeConfig().catch((e) => {
        throw toServiceError(e);
      });
      let next = config;
      if (pathChanged) {
        next = removeServeEntry(next, { key, path: row.path ?? "/" }).config;
      }
      next = upsertServeEntry(next, {
        key,
        path: nextPath ?? "/",
        proxy: `http://127.0.0.1:${targetPort ?? row.hostPort}`,
        ...(funnelChanged ? { funnel: patch.funnel } : {}),
      });
      await client.putServeConfig(next, { etag }).catch((e) => {
        throw toServiceError(e);
      });
      if (pathChanged) set.path = nextPath;
    }
  } else {
    // Cloudflare: only the path can change (hostname/service/port are fixed for v1).
    if (patch.path !== undefined && nextPath !== row.path) {
      set.path = nextPath;
      if (row.integrationId) {
        const saved = await db.update(domains).set(set).where(eq(domains.id, id));
        void saved;
        try {
          await reconcileCloudflareTunnel(row.integrationId, { ...deps, db });
        } catch (err) {
          const e = toServiceError(err);
          await db
            .update(domains)
            .set({ status: "error", lastError: e.message, updatedAt: new Date() })
            .where(eq(domains.id, id));
          throw e;
        }
      }
    }
  }

  await db.update(domains).set(set).where(eq(domains.id, id));
  await writeAudit(
    { userId: deps.userId ?? null, action: "domain.update", target: row.hostname ?? `${row.service}:${row.hostPort}`, details: { id, fields: Object.keys(patch) } },
    db,
  );
  const fresh = (await db.select().from(domains).where(eq(domains.id, id)).limit(1))[0]!;
  return { domain: await viewOf(db, fresh, deps), deployment };
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export async function deleteDomain(id: string, deps: DomainDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  const row = await getDomainOr404(db, id);
  const stack = await getStack(db, row.stackId);

  try {
    if (row.provider === "cloudflare" && row.integrationId) {
      const integRow = (await db.select().from(integrations).where(eq(integrations.id, row.integrationId)).limit(1))[0];
      if (integRow) {
        const { integration, token } = await getIntegrationSecret(row.integrationId, db);
        if (token && row.hostname) {
          const client = (deps.cloudflare ?? ((t) => cloudflareClientFor(t)))(token, integration);
          const zone = await client.findZone(row.hostname).catch(() => null);
          if (zone) await client.deleteDnsRecord(zone.id, row.hostname);
          const accountId = accountString(integration.account, "accountId");
          const tunnelId = accountString(integration.account, "tunnelId");
          if (accountId && tunnelId) {
            const rules = await cloudflareIngress(db, row.integrationId, { excludeDomainIds: [id] });
            await client.putTunnelConfig(accountId, tunnelId, [...rules, { service: "http_status:404" }]);
          }
        }
      }
    } else if (row.provider === "tailscale" && row.integrationId) {
      const integRow = (await db.select().from(integrations).where(eq(integrations.id, row.integrationId)).limit(1))[0];
      const client = integRow ? (deps.tailscale ?? tailscaleClientFor)(integRow) : null;
      if (client) {
        const { etag, config } = await client.getServeConfig();
        const { config: next, removed } = removeServeEntry(config, {
          key: serveKey(row.hostname ?? "", TAILSCALE_SERVE_PORT),
          path: row.path ?? "/",
        });
        if (removed) await client.putServeConfig(next, { etag });
      }
    } else if (row.provider === "port" && stack?.managed && stack.composePath) {
      // Another domain (e.g. Tailscale serve) may share this binding — only
      // unpublish when nothing else points at the same host port.
      const shared = await siblingBindDomains(db, row.stackId, row.service, row.containerPort, row.id);
      if (!shared.some((r) => r.hostPort === row.hostPort)) {
        await publishHostPort(
          { stack, service: row.service, containerPort: row.containerPort, hostPort: null, action: "unpublish" },
          deps,
          db,
        );
      }
    }
  } catch (err) {
    throw toServiceError(err);
  }

  await db.delete(domains).where(eq(domains.id, id));
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "domain.delete",
      target: row.hostname ?? `${row.service}:${row.hostPort}`,
      details: { id, provider: row.provider, hostname: row.hostname, hostPort: row.hostPort },
    },
    db,
  );
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

async function setDomainStatus(db: Db, id: string, status: Domain["status"], lastError: string | null): Promise<Domain> {
  await db.update(domains).set({ status, lastError, updatedAt: new Date() }).where(eq(domains.id, id));
  const fresh = (await db.select().from(domains).where(eq(domains.id, id)).limit(1))[0]!;
  if (status === "error") void notifyDomainError(db, fresh).catch((err) => console.error("domain notification failed", err));
  return fresh;
}

/** Fire-and-forget event when a check lands a domain on "error". Never blocks the check. */
async function notifyDomainError(db: Db, row: Domain): Promise<void> {
  const target = row.hostname ?? `${row.service}:${row.containerPort}`;
  let href: string | null = null;
  const stack = await getStack(db, row.stackId).catch(() => null);
  if (stack) {
    const p = await db.select({ slug: projects.slug }).from(projects).where(eq(projects.id, stack.projectId)).limit(1);
    if (p[0]) href = `/projects/${p[0].slug}/domains`;
  }
  await notify(db, "domain.error", `Domain ${target} has a problem`, {
    body: row.lastError,
    target,
    href,
  });
}

/** Re-verify a domain against reality; updates status + lastError. */
export async function checkDomain(id: string, deps: DomainDeps = {}): Promise<DomainCheckResult> {
  const db = deps.db ?? getDb();
  const row = await getDomainOr404(db, id);
  const stack = await getStack(db, row.stackId);

  if (row.provider === "port") {
    const docker = requireDocker(deps);
    const containers = await dockerCall("Could not list containers", () => docker.listContainers());
    const published = containers.some(
      (c) =>
        (stack ? workloadKey(c) === stack.composeProject : true) &&
        (c.ports ?? []).some((p: ContainerPort) => p.publicPort === row.hostPort && p.privatePort === row.containerPort),
    );
    const fresh = await setDomainStatus(
      db,
      id,
      published ? "active" : "error",
      published ? null : `Port ${row.hostPort} isn't published right now. Redeploy ${stack?.name ?? "the stack"}, or remove the domain.`,
    );
    return { domain: await viewOf(db, fresh, deps), checks: { published } };
  }

  if (row.provider === "tailscale") {
    const integRow = row.integrationId
      ? (await db.select().from(integrations).where(eq(integrations.id, row.integrationId)).limit(1))[0]
      : null;
    const client = integRow ? (deps.tailscale ?? tailscaleClientFor)(integRow) : null;
    if (!integRow || !client) {
      const fresh = await setDomainStatus(
        db,
        id,
        "error",
        integRow
          ? "This domain's Tailscale integration uses an API key — Serve needs the local socket."
          : "The Tailscale integration this domain used was removed.",
      );
      return { domain: await viewOf(db, fresh, deps), checks: { entry: null } };
    }
    try {
      const { config } = await client.getServeConfig();
      const entry = findServeEntry(config, serveKey(row.hostname ?? "", TAILSCALE_SERVE_PORT), row.path ?? "/");
      const targetMatch = entry?.proxy === `http://127.0.0.1:${row.hostPort}`;
      const ok = !!entry && targetMatch;
      const fresh = await setDomainStatus(
        db,
        id,
        ok ? "active" : "error",
        ok
          ? null
          : entry
            ? `Tailscale serves a different target (${entry.proxy}). Edit the domain to fix it.`
            : "The serve entry is missing — edit the domain to recreate it.",
      );
      return { domain: await viewOf(db, fresh, deps), checks: { entry: !!entry, targetMatch, funnel: entry?.funnel ?? null } };
    } catch (err) {
      const e = toServiceError(err);
      const fresh = await setDomainStatus(db, id, "error", e.hint ? `${e.message} ${e.hint}` : e.message);
      return { domain: await viewOf(db, fresh, deps), checks: { entry: null } };
    }
  }

  // Cloudflare
  const integRow = row.integrationId
    ? (await db.select().from(integrations).where(eq(integrations.id, row.integrationId)).limit(1))[0]
    : null;
  const checks: Record<string, boolean | null> = { dns: null, ingress: null, connector: null };
  if (!integRow) {
    const fresh = await setDomainStatus(db, id, "error", "The Cloudflare integration this domain used was removed.");
    return { domain: await viewOf(db, fresh, deps), checks };
  }
  try {
    const { integration, token } = await getIntegrationSecret(integRow.id, db);
    if (!token) throw new ServiceError(400, "The Cloudflare integration has no API token.", { code: "bad_token" });
    const client = (deps.cloudflare ?? ((t) => cloudflareClientFor(t)))(token, integration);
    const accountId = accountString(integration.account, "accountId");
    const tunnelId = accountString(integration.account, "tunnelId");

    const zone = row.hostname ? await client.findZone(row.hostname) : null;
    if (zone && row.hostname) {
      const records = await client.listDnsRecords(zone.id, row.hostname);
      checks.dns = records.some((r) => r.type === "CNAME" && r.content === tunnelDnsTarget(tunnelId ?? ""));
    } else {
      checks.dns = false;
    }
    if (accountId && tunnelId) {
      const rules = await client.getTunnelConfig(accountId, tunnelId);
      checks.ingress = rules.some(
        (r) => r.hostname === row.hostname && (r.path ?? null) === (row.path ?? null),
      );
      const status = await client.getTunnelStatus(accountId, tunnelId);
      checks.connector = status.connections > 0;
    }

    const missing: string[] = [];
    if (checks.dns === false) missing.push("its DNS record is missing");
    if (checks.ingress === false) missing.push("the tunnel no longer routes it");
    const ok = checks.dns === true && checks.ingress === true;
    let lastError: string | null = null;
    if (!ok) {
      lastError = `Cloudflare says ${missing.join(" and ")}. Edit the domain to fix it, or remove it.`;
    } else if (checks.connector === false) {
      lastError = "The tunnel connector (home-cloudflared) isn't running — the domain won't answer until it starts.";
    }
    const fresh = await setDomainStatus(db, id, ok ? "active" : "error", lastError);
    return { domain: await viewOf(db, fresh, deps), checks };
  } catch (err) {
    const e = toServiceError(err);
    const fresh = await setDomainStatus(db, id, "error", e.hint ? `${e.message} ${e.hint}` : e.message);
    return { domain: await viewOf(db, fresh, deps), checks };
  }
}

/** Convenience for the PATCH response: recompute the port URL prefix client-side. */
export function isValidPortNumber(n: unknown): n is number {
  return isValidPort(n);
}
