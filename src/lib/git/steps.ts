import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { deployments, stacks, type Stack } from "@/lib/db/schema";
import { pullStep, upStep, validateStep, type DeployStep } from "@/lib/deploy/engine";
import { ServiceError } from "@/lib/errors";
import { getIntegrationSecret } from "@/lib/integrations/service";
import { checkoutStackRepo, type CheckoutOptions } from "./checkout";
import { getGitProvider, type GitProvider, type GitProviderDeps } from "./providers";

/**
 * Deployment steps for git-sourced stacks. `gitSteps(stack)` prepends a
 * checkout step to the standard validate → pull → up pipeline; engine's
 * defaultSteps uses it when `stack.source === "git"` for deploy/redeploy.
 */

export interface GitStepDeps {
  db?: Db;
  /** Skip provider resolution entirely (tests). */
  provider?: GitProvider;
  /** Skip the integration fetch (tests). */
  token?: string | null;
  fetch?: typeof fetch;
  checkout?: (opts: CheckoutOptions) => Promise<{ sha: string; message: string; author: string; date: string; composePath: string }>;
}

/** `<dir>/src/<composeFile>` → `<dir>` */
export function stackDirFromComposePath(composePath: string, composeFile: string): string {
  let srcDir = path.dirname(composePath);
  for (let i = 1; i < composeFile.split("/").length; i++) srcDir = path.dirname(srcDir);
  return path.dirname(srcDir);
}

const firstLine = (s: string) => s.split("\n", 1)[0]?.trim() ?? "";

/** Resolve integration + provider for a stack's git config. */
async function providerForStack(stack: Stack, deps: GitStepDeps): Promise<{ provider: GitProvider; token: string | null }> {
  if (deps.provider) return { provider: deps.provider, token: deps.token ?? null };
  const git = stack.git;
  if (!git?.integrationId) {
    throw new ServiceError(400, "This stack lost its Git connection.", {
      code: "no_integration",
      hint: "Reconnect the provider in the stack's Git settings, then redeploy.",
    });
  }
  const db = deps.db ?? getDb();
  const { integration, token } = await getIntegrationSecret(git.integrationId, db);
  const provider = await getGitProvider(integration, token, { fetch: deps.fetch } satisfies GitProviderDeps);
  return { provider, token };
}

function checkoutStep(deps: GitStepDeps): DeployStep {
  return {
    name: "Fetch from Git",
    async run(ctx) {
      const stack = ctx.stack;
      const git = stack.git;
      if (!git) throw new ServiceError(400, "This stack is not connected to a git repository.", { code: "not_git" });
      const db = deps.db ?? getDb();
      const { provider, token } = await providerForStack(stack, deps);

      const repo = await provider.getRepository(git.repo);
      const checkout = deps.checkout ?? checkoutStackRepo;
      const stackDir = stackDirFromComposePath(stack.composePath!, git.composeFile);
      const result = await checkout({
        stackDir,
        composeFile: git.composeFile,
        cloneUrl: repo.cloneUrl,
        branch: git.branch,
        token,
        kind: provider.kind,
        repoFullName: git.repo,
        demo: provider.demo === true,
        log: (line) => ctx.log(line, "system"),
      });

      const now = new Date();
      await db
        .update(stacks)
        .set({ git: { ...git, lastCommitSha: result.sha }, updatedAt: now })
        .where(eq(stacks.id, stack.id));
      await db
        .update(deployments)
        .set({ commitSha: result.sha, commitMessage: firstLine(result.message) || null })
        .where(eq(deployments.id, ctx.deploymentId));
      ctx.log(`Checked out ${git.repo}@${git.branch} ${result.sha.slice(0, 7)} — ${firstLine(result.message)}`, "system");
      return `Deployed ${git.repo}@${result.sha.slice(0, 7)}`;
    },
  };
}

/**
 * [checkout, validate, pull, up] — used by engine.defaultSteps for git
 * deploy/redeploy. The stack argument is only for signature clarity; the
 * steps read `ctx.stack` (the fresh row) at run time.
 */
export function gitSteps(_stack: Pick<Stack, "source" | "managed">, deps: GitStepDeps = {}): DeployStep[] {
  return [checkoutStep(deps), validateStep, pullStep, upStep];
}
