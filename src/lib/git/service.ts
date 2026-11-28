import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { integrations, projects, stacks, type Stack, type StackGitConfig } from "@/lib/db/schema";
import { enqueueDeployment } from "@/lib/deploy/engine";
import type { DeploymentBrief } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { getIntegrationSecret } from "@/lib/integrations/service";
import { latestDeploymentRows, toDeploymentBrief } from "@/lib/projects/service";
import { decryptSecret, encryptSecret, secretHint } from "@/lib/secrets";
import { getStackOr404 } from "@/lib/stacks/service";
import { getGitProvider, type GitProvider, type GitProviderDeps } from "./providers";
import { webhookUrlFor } from "./webhook";

/**
 * Stack git settings: view (with webhook URL + secret hint), update
 * (branch/composeFile/autoDeploy/pollIntervalMin), secret rotation and a
 * manual "check for updates" that mirrors the poller.
 */

export interface GitDeps extends GitProviderDeps {
  db?: Db;
  provider?: GitProvider;
  userId?: string | null;
  demo?: boolean;
}

export interface GitSettingsView {
  integrationId: string | null;
  repo: string;
  branch: string;
  composeFile: string;
  autoDeploy: boolean;
  pollIntervalMin: number | null;
  lastCommitSha: string | null;
  lastCheckedAt: string | null;
  webhook: {
    /** Absolute URL when HOME_PUBLIC_URL is set, else null. */
    url: string | null;
    /** Always-available path (reverse-proxied installs). */
    path: string;
    /** Last chars of the current secret for identification. */
    secretHint: string;
    hasSecret: boolean;
    /** True when Home registered the hook itself at create time. */
    managed: boolean;
  };
}

function gitOr400(stack: Stack): StackGitConfig & { integrationId: string | null } {
  if (stack.source !== "git" || !stack.git) {
    throw new ServiceError(400, "This stack is not connected to a git repository.", {
      code: "not_git",
      hint: "Only stacks created from Git have Git settings.",
    });
  }
  return stack.git;
}

export async function getGitSettings(stackId: string, db: Db = getDb()): Promise<GitSettingsView> {
  const stack = await getStackOr404(stackId, db);
  const git = gitOr400(stack);
  let secretH = "";
  if (git.webhookSecretEnc) {
    try {
      secretH = secretHint(decryptSecret(git.webhookSecretEnc));
    } catch {
      secretH = "";
    }
  }
  const wh = webhookUrlFor(stack.id);
  return {
    integrationId: git.integrationId,
    repo: git.repo,
    branch: git.branch,
    composeFile: git.composeFile,
    autoDeploy: git.autoDeploy,
    pollIntervalMin: git.pollIntervalMin,
    lastCommitSha: git.lastCommitSha,
    lastCheckedAt: git.lastCheckedAt ?? null,
    webhook: {
      url: wh.url,
      path: wh.path,
      secretHint: secretH,
      hasSecret: !!git.webhookSecretEnc,
      managed: !!process.env.HOME_PUBLIC_URL,
    },
  };
}

export const updateGitSettingsSchema = z.object({
  branch: z.string().trim().min(1).max(200).optional(),
  composeFile: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((p) => !p.startsWith("/") && !p.split("/").some((s) => s === ".." || s === ""), "Use a path inside the repo, like compose.yaml.")
    .optional(),
  autoDeploy: z.boolean().optional(),
  pollIntervalMin: z.number().int().min(0).max(1440).nullish(),
});

async function providerFor(stack: Stack, deps: GitDeps): Promise<{ provider: GitProvider; token: string | null }> {
  if (deps.provider) return { provider: deps.provider, token: null };
  const git = gitOr400(stack);
  if (!git.integrationId) {
    throw new ServiceError(400, "This stack has no connected provider.", {
      code: "no_integration",
      hint: "Recreate the stack from a repository to pick a provider.",
    });
  }
  const { integration, token } = await getIntegrationSecret(git.integrationId, deps.db ?? getDb());
  const provider = await getGitProvider(integration, token, { fetch: deps.fetch, demo: deps.demo });
  return { provider, token };
}

export async function updateGitSettings(
  stackId: string,
  patch: z.infer<typeof updateGitSettingsSchema>,
  deps: GitDeps = {},
): Promise<GitSettingsView> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(stackId, db);
  const git = gitOr400(stack);

  const next: StackGitConfig = { ...git };
  if (patch.autoDeploy !== undefined) next.autoDeploy = patch.autoDeploy;
  if (patch.pollIntervalMin !== undefined) next.pollIntervalMin = patch.pollIntervalMin && patch.pollIntervalMin > 0 ? patch.pollIntervalMin : null;

  const branchChanged = patch.branch !== undefined && patch.branch !== git.branch;
  const fileChanged = patch.composeFile !== undefined && patch.composeFile !== git.composeFile;
  if (branchChanged || fileChanged) {
    const { provider } = await providerFor(stack, deps);
    const branch = patch.branch ?? git.branch;
    try {
      await provider.getLatestCommit(git.repo, branch);
    } catch (err) {
      if (err instanceof ServiceError && err.status === 404) {
        throw new ServiceError(400, `The branch "${branch}" does not exist on ${git.repo}.`, {
          code: "branch_not_found",
          field: "branch",
          hint: "Pick a branch that exists on the repository.",
        });
      }
      throw err;
    }
    const file = patch.composeFile ?? git.composeFile;
    try {
      await provider.getFile(git.repo, file, branch);
    } catch (err) {
      if (err instanceof ServiceError && err.code === "not_found") {
        throw new ServiceError(400, `${file} was not found on ${git.repo}@${branch}.`, {
          code: "compose_not_found",
          field: "composeFile",
          hint: "Pick a compose file that exists on that branch.",
        });
      }
      throw err;
    }
    next.branch = branch;
    next.composeFile = file;
    // Force the next deploy/poll to treat the repo as changed.
    next.lastCheckedAt = null;
  }

  await db.update(stacks).set({ git: next, updatedAt: new Date() }).where(eq(stacks.id, stackId));
  await writeAudit(
    { userId: deps.userId ?? null, action: "stack.git.update", target: stack.name, details: { id: stackId, fields: Object.keys(patch) } },
    db,
  );
  return getGitSettings(stackId, db);
}

/** New webhook secret; the provider hook must be updated to match (or is re-registered when managed). */
export async function rotateWebhookSecret(stackId: string, deps: GitDeps = {}): Promise<GitSettingsView> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(stackId, db);
  const git = gitOr400(stack);
  const secret = randomBytes(32).toString("hex");
  await db
    .update(stacks)
    .set({ git: { ...git, webhookSecretEnc: encryptSecret(secret) }, updatedAt: new Date() })
    .where(eq(stacks.id, stackId));
  await writeAudit({ userId: deps.userId ?? null, action: "stack.git.rotate-secret", target: stack.name, details: { id: stackId } }, db);
  return getGitSettings(stackId, db);
}

export interface CheckForUpdatesResult {
  checked: true;
  changed: boolean;
  remoteSha: string;
  remoteMessage: string;
  /** Enqueued deployment id when a deploy was triggered. */
  deploymentId: string | null;
}

/** Manual "Check for updates": same comparison the poller makes. */
export async function checkGitStackForUpdates(stackId: string, deps: GitDeps = {}): Promise<CheckForUpdatesResult> {
  const db = deps.db ?? getDb();
  const stack = await getStackOr404(stackId, db);
  const git = gitOr400(stack);
  const { provider } = await providerFor(stack, deps);
  const head = await provider.getLatestCommit(git.repo, git.branch);
  const now = new Date();
  await db
    .update(stacks)
    .set({ git: { ...git, lastCheckedAt: now.toISOString() } })
    .where(eq(stacks.id, stackId));
  if (head.sha === git.lastCommitSha) {
    return { checked: true, changed: false, remoteSha: head.sha, remoteMessage: head.message, deploymentId: null };
  }
  const deployment = await enqueueDeployment(
    {
      stackId,
      trigger: "git_poll",
      action: "deploy",
      meta: { commitSha: head.sha, commitMessage: head.message, summary: `Deployed ${head.sha.slice(0, 7)} (update check)` },
    },
    { db },
  );
  return { checked: true, changed: true, remoteSha: head.sha, remoteMessage: head.message, deploymentId: deployment.id };
}

// ---------------------------------------------------------------------------
// Module view: every git-sourced stack across projects
// ---------------------------------------------------------------------------

export interface GitStackListItem {
  stackId: string;
  stackSlug: string;
  name: string;
  projectId: string;
  projectName: string;
  projectSlug: string;
  /** Provider kind of the stack's integration; null when the connection was removed. */
  providerKind: string | null;
  /** Integration display name ("GitHub (alex)"); null when removed. */
  providerName: string | null;
  repo: string;
  branch: string;
  composeFile: string;
  autoDeploy: boolean;
  pollIntervalMin: number | null;
  lastCommitSha: string | null;
  lastCheckedAt: string | null;
  latestDeployment: DeploymentBrief | null;
}

/** All stacks with source "git", joined to their project, integration kind/name and latest deployment. */
export async function listGitStacks(db: Db = getDb()): Promise<GitStackListItem[]> {
  const [stackRows, projectRows, integrationRows, latestRows] = await Promise.all([
    db.select().from(stacks).where(eq(stacks.source, "git")).orderBy(asc(stacks.createdAt)),
    db.select({ id: projects.id, name: projects.name, slug: projects.slug }).from(projects),
    db.select({ id: integrations.id, kind: integrations.kind, name: integrations.name }).from(integrations),
    latestDeploymentRows(db),
  ]);
  const projectById = new Map(projectRows.map((p) => [p.id, p]));
  const integrationById = new Map(integrationRows.map((i) => [i.id, i]));
  const latestByStack = new Map(latestRows.map((d) => [d.stackId, d]));
  const out: GitStackListItem[] = [];
  for (const s of stackRows) {
    const project = projectById.get(s.projectId);
    if (!project || !s.git) continue;
    const integration = s.git.integrationId ? integrationById.get(s.git.integrationId) : undefined;
    const latest = latestByStack.get(s.id);
    out.push({
      stackId: s.id,
      stackSlug: s.slug,
      name: s.name,
      projectId: project.id,
      projectName: project.name,
      projectSlug: project.slug,
      providerKind: integration?.kind ?? null,
      providerName: integration?.name ?? null,
      repo: s.git.repo,
      branch: s.git.branch,
      composeFile: s.git.composeFile,
      autoDeploy: s.git.autoDeploy,
      pollIntervalMin: s.git.pollIntervalMin,
      lastCommitSha: s.git.lastCommitSha,
      lastCheckedAt: s.git.lastCheckedAt ?? null,
      latestDeployment: latest ? toDeploymentBrief(latest) : null,
    });
  }
  return out;
}
