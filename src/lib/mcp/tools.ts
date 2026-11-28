import { desc, eq, inArray } from "drizzle-orm";
import {
  createMcpToolRegistry,
  type JsonSchema,
  type McpToolDefinition,
  type McpToolRegistry,
} from "@/lib/adapters";
import { runCleanup } from "@/app/api/debloat/service";
import { createBackup } from "@/lib/backups/service";
import { toBackupView } from "@/lib/backups/engine";
import { getDb, type Db } from "@/lib/db/client";
import { backups, domains, stacks } from "@/lib/db/schema";
import { DEBLOAT_CATEGORIES, planDebloat, selectFromPlan } from "@/lib/debloat/plan";
import { cancelDeployment, enqueueDeployment, toDeploymentView, type DeployAction } from "@/lib/deploy/engine";
import { listProjectDomains } from "@/lib/domains/service";
import { getDocker, type DockerClient } from "@/lib/docker";
import type { DebloatCategory, DebloatSelection } from "@/lib/docker/types";
import { getStackOr404, loadProjectDetail } from "@/lib/stacks/service";
import { loadGroups } from "@/lib/projects/service";

/**
 * The Home MCP tool set: typed wrappers over the real services (grouping,
 * stacks, deployments, debloat, backups, domains). Mutating tools declare
 * `destructive` + `requiresConfirmation` and take a `confirm` input — the
 * registry blocks unconfirmed calls before the handler runs. `ctx.dryRun`
 * previews the mutation without doing it.
 */

export interface HomeMcpDeps {
  db?: Db;
  docker?: DockerClient;
  dataDir?: string;
}

// ---------------------------------------------------------------------------
// Input validation — the JSON-RPC layer accepts anything; handlers fail fast.
// ---------------------------------------------------------------------------

type Args = Record<string, unknown>;

function asArgs(input: unknown): Args {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Expected an object with named arguments.");
  }
  return input as Args;
}

function reqString(args: Args, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) throw new Error(`"${key}" is required (non-empty string).`);
  return v.trim();
}

function optString(args: Args, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new Error(`"${key}" must be a string.`);
  const t = v.trim();
  return t || undefined;
}

function optStringArray(args: Args, key: string): string[] | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new Error(`"${key}" must be an array of strings.`);
  }
  return (v as string[]).map((s) => s.trim()).filter(Boolean);
}

/** `confirm: boolean` appended to every mutating tool's input schema. */
const CONFIRM_PROP: Record<string, JsonSchema> = {
  confirm: {
    type: "boolean",
    description: "Must be true to run the mutation. Omit or false → the call is refused without changing anything.",
  },
};

function dockerOf(deps: HomeMcpDeps): DockerClient {
  return deps.docker ?? getDocker();
}

function dbOf(deps: HomeMcpDeps): Db {
  return deps.db ?? getDb();
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

function buildTools(deps: HomeMcpDeps): McpToolDefinition[] {
  return [
    {
      name: "list_projects",
      title: "List projects",
      description:
        "List every registered Home project with its stacks and aggregate container status, plus any detected compose groups that aren't projects yet.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      destructive: false,
      handler: async () => {
        const overview = await loadGroups(dbOf(deps), dockerOf(deps));
        const projects = overview.groups
          .filter((g) => g.projectId !== null)
          .map((g) => ({
            id: g.projectId,
            name: g.name,
            slug: g.slug,
            status: g.status,
            running: g.runningCount,
            total: g.total,
            stacks: g.stacks.map((s) => ({
              id: s.id,
              name: s.name,
              slug: s.slug,
              source: s.source,
              composeProject: s.composeProject,
              status: s.status,
              containers: s.containerCount,
            })),
          }));
        const detected = overview.groups
          .filter((g) => g.projectId === null && g.kind !== "ungrouped")
          .map((g) => ({ name: g.name, composeProject: g.composeProject, status: g.status, total: g.total }));
        return { projects, detected, demoMode: overview.demoMode, docker: overview.docker };
      },
    },
    {
      name: "get_project",
      title: "Get a project",
      description: "Full detail of one project by id or slug: stacks, containers, status and Docker reachability.",
      inputSchema: {
        type: "object",
        properties: {
          slug: { type: "string", description: "Project id or slug (e.g. \"media\")." },
        },
        required: ["slug"],
        additionalProperties: false,
      },
      destructive: false,
      handler: async (input) => {
        const detail = await loadProjectDetail(reqString(asArgs(input), "slug"), { db: deps.db, docker: dockerOf(deps) });
        return {
          project: {
            id: detail.project.id,
            name: detail.project.name,
            slug: detail.project.slug,
            description: detail.project.description,
            icon: detail.project.icon,
          },
          status: detail.group?.status ?? "empty",
          stacks: detail.stacks.map((s) => ({
            id: s.id,
            name: s.name,
            slug: s.slug,
            source: s.source,
            managed: s.managed,
            composeProject: s.composeProject,
            status: s.summary?.status ?? "empty",
            containers: s.summary?.containerCount ?? 0,
          })),
          containers: (detail.group?.containers ?? []).map((c) => ({
            id: c.id,
            name: c.name,
            image: c.image,
            state: c.state,
            status: c.status,
            composeProject: c.composeProject,
          })),
          docker: detail.docker,
          demoMode: detail.demoMode,
        };
      },
    },
    {
      name: "deploy_stack",
      title: "Run a stack action",
      description:
        "Enqueue a compose action on a stack (up, down, pull, restart or redeploy) as a deployment. Returns the deployment id to poll via the deployments log. Mutating — needs confirm: true.",
      inputSchema: {
        type: "object",
        properties: {
          stackId: { type: "string", description: "Stack id (see list_projects)." },
          action: {
            type: "string",
            enum: ["up", "down", "pull", "restart", "redeploy"],
            description: "Compose action to run.",
          },
          removeVolumes: {
            type: "boolean",
            description: "For down only: also remove the stack's named volumes.",
          },
          ...CONFIRM_PROP,
        },
        required: ["stackId", "action"],
        additionalProperties: false,
      },
      destructive: true,
      requiresConfirmation: true,
      handler: async (input, ctx) => {
        const args = asArgs(input);
        const stackId = reqString(args, "stackId");
        const action = reqString(args, "action") as DeployAction;
        if (!["up", "down", "pull", "restart", "redeploy"].includes(action)) {
          throw new Error('"action" must be one of up, down, pull, restart, redeploy.');
        }
        const removeVolumes = action === "down" && args.removeVolumes === true;
        const stack = await getStackOr404(stackId, dbOf(deps));
        if (ctx.dryRun) {
          return {
            dryRun: true,
            wouldEnqueue: { stackId: stack.id, stack: stack.name, action, removeVolumes },
            hint: 'Re-run with "confirm": true and no dryRun to start the deployment.',
          };
        }
        const deployment = await enqueueDeployment(
          {
            stackId: stack.id,
            trigger: "manual",
            action,
            meta: { removeVolumes },
          },
          { db: dbOf(deps), dataDir: deps.dataDir },
        );
        return { deployment: toDeploymentView(deployment) };
      },
    },
    {
      name: "cancel_deployment",
      title: "Cancel a deployment",
      description: "Cancel a queued deployment or abort a running one. Mutating — needs confirm: true.",
      inputSchema: {
        type: "object",
        properties: {
          deploymentId: { type: "string", description: "Deployment id returned by deploy_stack." },
          ...CONFIRM_PROP,
        },
        required: ["deploymentId"],
        additionalProperties: false,
      },
      destructive: true,
      requiresConfirmation: true,
      handler: async (input, ctx) => {
        const args = asArgs(input);
        const id = reqString(args, "deploymentId");
        if (ctx.dryRun) {
          return { dryRun: true, wouldCancel: id, hint: 'Re-run with "confirm": true and no dryRun to cancel.' };
        }
        const deployment = await cancelDeployment(id, { db: dbOf(deps) });
        return { deployment: toDeploymentView(deployment) };
      },
    },
    {
      name: "debloat_scan",
      title: "Scan for reclaimable space",
      description:
        "Scan Docker for dangling/unused images, exited containers, orphaned volumes and build cache. Returns the full plan with per-item ids — pass ids or whole categories to debloat_cleanup.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      destructive: false,
      handler: async () => {
        const plan = planDebloat(await dockerOf(deps).diskUsage());
        return plan;
      },
    },
    {
      name: "debloat_cleanup",
      title: "Clean up Docker resources",
      description:
        "Delete reclaimable Docker resources: whole categories and/or individual item ids from a debloat_scan plan. The server re-scans and only deletes what is still reclaimable. Mutating — needs confirm: true.",
      inputSchema: {
        type: "object",
        properties: {
          categories: {
            type: "array",
            items: {
              type: "string",
              enum: [...DEBLOAT_CATEGORIES],
            },
            description: "Whole categories to clean.",
          },
          ids: {
            type: "array",
            items: { type: "string" },
            description: "Individual item ids from debloat_scan (any category).",
          },
          ...CONFIRM_PROP,
        },
        additionalProperties: false,
      },
      destructive: true,
      requiresConfirmation: true,
      handler: async (input, ctx) => {
        const args = asArgs(input);
        const categories = optStringArray(args, "categories");
        const ids = optStringArray(args, "ids");
        if ((!categories || categories.length === 0) && (!ids || ids.length === 0)) {
          throw new Error('Pass "categories" (whole categories) or "ids" (items from debloat_scan).');
        }
        const client = dockerOf(deps);
        const plan = planDebloat(await client.diskUsage());
        const selection: DebloatSelection = {};
        for (const cat of categories ?? []) {
          if (!DEBLOAT_CATEGORIES.includes(cat as DebloatCategory)) {
            throw new Error(`Unknown category "${cat}". Use one of: ${DEBLOAT_CATEGORIES.join(", ")}.`);
          }
          selection[cat as DebloatCategory] = plan.categories[cat as DebloatCategory].items.map((i) => i.id);
        }
        for (const id of ids ?? []) {
          const cat = DEBLOAT_CATEGORIES.find((c) => plan.categories[c].items.some((i) => i.id === id));
          if (!cat) throw new Error(`"${id}" isn't in the current plan — run debloat_scan again for fresh ids.`);
          selection[cat] = [...new Set([...(selection[cat] ?? []), id])];
        }
        const items = selectFromPlan(plan, selection);
        if (items.length === 0) {
          return { removed: 0, reclaimedBytes: 0, note: "Nothing to clean up — the selection matched no reclaimable items." };
        }
        if (ctx.dryRun) {
          return {
            dryRun: true,
            items: items.map((i) => ({ category: i.category, id: i.id, label: i.label, bytes: i.bytes })),
            reclaimedBytes: items.reduce((acc, i) => acc + i.bytes, 0),
            hint: 'Re-run with "confirm": true and no dryRun to delete these.',
          };
        }
        const outcome = await runCleanup({ client, selection, userId: ctx.userId, db: dbOf(deps) });
        if (!outcome.ok) {
          throw new Error("Nothing to clean up — the selected items are already gone. Run debloat_scan again.");
        }
        return {
          removed: outcome.result.results.filter((r) => r.ok).length,
          failed: outcome.result.failed,
          reclaimedBytes: outcome.result.reclaimedBytes,
          failures: outcome.result.results.filter((r) => !r.ok).map((r) => ({ id: r.item.id, label: r.item.label, error: r.error ?? "Unknown error" })),
          plan: outcome.plan,
        };
      },
    },
    {
      name: "list_backups",
      title: "List backups",
      description: "List backups of one stack (newest first) with status, size and archive path.",
      inputSchema: {
        type: "object",
        properties: {
          stackId: { type: "string", description: "Stack id (see list_projects)." },
        },
        required: ["stackId"],
        additionalProperties: false,
      },
      destructive: false,
      handler: async (input) => {
        const args = asArgs(input);
        const db = dbOf(deps);
        const stack = await getStackOr404(reqString(args, "stackId"), db);
        const rows = await db
          .select()
          .from(backups)
          .where(eq(backups.stackId, stack.id))
          .orderBy(desc(backups.startedAt))
          .limit(100);
        return { backups: rows.map((r) => toBackupView(r, stack.name)) };
      },
    },
    {
      name: "create_backup",
      title: "Create a backup",
      description:
        "Queue a backup of a stack: all named volumes plus the stack's files. Returns the backup view — poll list_backups for completion. Mutating — needs confirm: true.",
      inputSchema: {
        type: "object",
        properties: {
          stackId: { type: "string", description: "Stack id (see list_projects)." },
          volumes: {
            type: "array",
            items: { type: "string" },
            description: 'Named volumes to include. Default "all".',
          },
          includeFiles: {
            type: "boolean",
            description: "Also archive the stack's files (compose, env, mounts). Default true.",
          },
          stopContainers: {
            type: "boolean",
            description: "Stop the stack's containers for a consistent snapshot, then start them again. Default false.",
          },
          ...CONFIRM_PROP,
        },
        required: ["stackId"],
        additionalProperties: false,
      },
      destructive: true,
      requiresConfirmation: true,
      handler: async (input, ctx) => {
        const args = asArgs(input);
        const stackId = reqString(args, "stackId");
        const db = dbOf(deps);
        const stack = await getStackOr404(stackId, db);
        const volumes = optStringArray(args, "volumes");
        const includeFiles = args.includeFiles !== false;
        const stopContainers = args.stopContainers === true;
        if (ctx.dryRun) {
          return {
            dryRun: true,
            wouldBackup: { stackId: stack.id, stack: stack.name, volumes: volumes ?? "all", includeFiles, stopContainers },
            hint: 'Re-run with "confirm": true and no dryRun to start the backup.',
          };
        }
        const backup = await createBackup(
          stack.projectId,
          { stackId: stack.id, volumes: volumes && volumes.length > 0 ? volumes : "all", includeFiles, stopContainers },
          { db, dataDir: deps.dataDir, userId: ctx.userId },
        );
        return { backup };
      },
    },
    {
      name: "list_domains",
      title: "List domains",
      description:
        "List domain entries (Cloudflare Tunnel, Tailscale Serve, host ports). Pass projectId to scope to one project, or omit for every domain.",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "Project id or slug. Omit for all domains." },
        },
        additionalProperties: false,
      },
      destructive: false,
      handler: async (input) => {
        const args = asArgs(input);
        const projectId = optString(args, "projectId");
        const db = dbOf(deps);
        if (projectId) {
          const res = await listProjectDomains(projectId, { db, docker: dockerOf(deps) });
          return { domains: res.domains };
        }
        const rows = await db.select().from(domains).orderBy(desc(domains.createdAt)).limit(500);
        const stackIds = [...new Set(rows.map((r) => r.stackId))];
        const stackRows = stackIds.length
          ? await db.select().from(stacks).where(inArray(stacks.id, stackIds))
          : [];
        const byStack = new Map(stackRows.map((s) => [s.id, s]));
        return {
          domains: rows.map((d) => {
            const stack = byStack.get(d.stackId);
            return {
              id: d.id,
              projectId: stack?.projectId ?? null,
              stackId: d.stackId,
              stackName: stack?.name ?? null,
              provider: d.provider,
              service: d.service,
              containerPort: d.containerPort,
              hostname: d.hostname,
              hostPort: d.hostPort,
              path: d.path,
              status: d.status,
              lastError: d.lastError,
              createdAt: d.createdAt.toISOString(),
              updatedAt: d.updatedAt.toISOString(),
            };
          }),
        };
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/** Register the Home tool set on a registry. Names are fixed and snake_case. */
export function registerHomeTools(registry: McpToolRegistry, deps: HomeMcpDeps = {}): McpToolRegistry {
  for (const tool of buildTools(deps)) registry.register(tool);
  return registry;
}

export type HomeToolName =
  | "list_projects"
  | "get_project"
  | "deploy_stack"
  | "cancel_deployment"
  | "debloat_scan"
  | "debloat_cleanup"
  | "list_backups"
  | "create_backup"
  | "list_domains";

const g = globalThis as unknown as { __homeMcpRegistry?: McpToolRegistry };

/**
 * Process-wide registry for the JSON-RPC route (globalThis so hot reloads and
 * route chunks share it). Tests should build their own via
 * `createMcpToolRegistry()` + `registerHomeTools(registry, deps)` instead.
 */
export function getHomeMcpRegistry(deps: HomeMcpDeps = {}): McpToolRegistry {
  if (!g.__homeMcpRegistry) {
    g.__homeMcpRegistry = registerHomeTools(createMcpToolRegistry(), deps);
  }
  return g.__homeMcpRegistry;
}
