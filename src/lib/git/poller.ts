import { and, eq, inArray } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { deployments, stacks, type Stack } from "@/lib/db/schema";
import { enqueueDeployment } from "@/lib/deploy/engine";
import { getIntegrationSecret } from "@/lib/integrations/service";
import { getGitProvider, type GitProvider } from "./providers";

/**
 * Poll remote heads of git stacks whose webhook can't reach Home (no public
 * URL): every TICK each stack with `pollIntervalMin` elapsed compares its
 * remote head sha to `git.lastCommitSha` and enqueues a `git_poll` deployment
 * when they differ. `lastCheckedAt` persists the check time across restarts.
 */

export const POLL_TICK_MS = 60_000;

const g = globalThis as unknown as { __homeGitPoller?: { timer: ReturnType<typeof setInterval> } };

export interface PollDeps {
  db?: Db;
  now?: () => Date;
  /** Provider override for tests. */
  providerFor?: (stack: Stack) => Promise<{ provider: GitProvider; token: string | null }>;
}

async function defaultProviderFor(stack: Stack, db: Db): Promise<{ provider: GitProvider; token: string | null }> {
  const git = stack.git!;
  if (!git.integrationId) throw new Error("no integration");
  const { integration, token } = await getIntegrationSecret(git.integrationId, db);
  const provider = await getGitProvider(integration, token);
  return { provider, token };
}

/**
 * Check one stack: compare remote head with lastCommitSha; enqueue git_poll
 * when changed. Always bumps lastCheckedAt so a failed check doesn't hot-loop.
 * Returns "deployed" | "unchanged" | "skipped" | "error".
 */
export async function pollStack(stack: Stack, deps: PollDeps = {}): Promise<"deployed" | "unchanged" | "skipped" | "error"> {
  const db = deps.db ?? getDb();
  const git = stack.git;
  if (!git || !git.pollIntervalMin || git.pollIntervalMin <= 0) return "skipped";

  const now = deps.now?.() ?? new Date();
  const lastChecked = git.lastCheckedAt ? new Date(git.lastCheckedAt).getTime() : 0;
  if (now.getTime() - lastChecked < git.pollIntervalMin * 60_000) return "skipped";

  const markChecked = () =>
    db.update(stacks).set({ git: { ...git, lastCheckedAt: now.toISOString() } }).where(eq(stacks.id, stack.id));

  try {
    const { provider } = await (deps.providerFor ?? ((s: Stack) => defaultProviderFor(s, db)))(stack);
    const head = await provider.getLatestCommit(git.repo, git.branch);
    await markChecked();
    if (head.sha === git.lastCommitSha) return "unchanged";
    // Don't pile a poll deploy behind a still-active one; after it finishes,
    // lastCommitSha matches the head anyway and the next tick is a no-op.
    const active = await db
      .select({ id: deployments.id })
      .from(deployments)
      .where(and(eq(deployments.stackId, stack.id), inArray(deployments.status, ["queued", "running"])))
      .limit(1);
    if (active.length > 0) return "skipped";
    await enqueueDeployment(
      {
        stackId: stack.id,
        trigger: "git_poll",
        action: "deploy",
        meta: { commitSha: head.sha, commitMessage: head.message, summary: `Deployed ${head.sha.slice(0, 7)} (polled)` },
      },
      { db },
    );
    return "deployed";
  } catch (err) {
    await markChecked().catch(() => undefined);
    console.error(`git poller: ${stack.name} (${git.repo}@${git.branch})`, err);
    return "error";
  }
}

/** One tick over every poller-enabled git stack. Returns per-stack outcomes. */
export async function pollGitStacks(deps: PollDeps = {}): Promise<Record<string, string>> {
  const db = deps.db ?? getDb();
  const rows = await db.select().from(stacks).where(eq(stacks.source, "git"));
  const out: Record<string, string> = {};
  for (const stack of rows) {
    if (!stack.git?.pollIntervalMin) continue;
    out[stack.id] = await pollStack(stack, { ...deps, db });
  }
  return out;
}

export function isGitPollerRunning(): boolean {
  return !!g.__homeGitPoller;
}

/** Start the interval (idempotent). Called from startup; respects HOME_SCHEDULER=off there. */
export function startGitPoller(deps: PollDeps & { tickMs?: number } = {}): void {
  if (g.__homeGitPoller) return;
  const tick = () => {
    pollGitStacks(deps).catch((err) => console.error("git poller tick failed", err));
  };
  const timer = setInterval(tick, deps.tickMs ?? POLL_TICK_MS);
  timer.unref?.();
  g.__homeGitPoller = { timer };
}

export function stopGitPoller(): void {
  if (!g.__homeGitPoller) return;
  clearInterval(g.__homeGitPoller.timer);
  g.__homeGitPoller = undefined;
}
