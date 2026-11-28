import type { GitProviderAdapter, GitProviderKind, Repository } from "@/lib/adapters/git";
import type { Paginated } from "@/lib/adapters/common";
import { isDemoMode } from "@/lib/docker";
import { ServiceError } from "@/lib/errors";
import type { Integration } from "@/lib/db/schema";
import { DemoGitProvider } from "./demo";
import { GiteaProvider } from "./gitea";
import { GitBucketProvider } from "./gitbucket";
import { GitHubProvider } from "./github";
import { GitLabProvider } from "./gitlab";
import type { GitProviderDeps } from "./shared";

export { DemoGitProvider } from "./demo";
export { PROVIDER_LABEL } from "./shared";
export type { GitProviderDeps } from "./shared";

export const GIT_PROVIDER_KINDS: readonly GitProviderKind[] = ["github", "gitea", "gitlab", "gitbucket"];

/**
 * The concrete providers expose a bit more than the adapter contract:
 * repo search (2nd arg to listRepositories) and yaml tree listing. The
 * extended signature stays assignable to GitProviderAdapter.
 */
export interface GitProvider extends GitProviderAdapter {
  listRepositories(cursor?: string, query?: string): Promise<Paginated<Repository>>;
  listYamlFiles(fullName: string, ref: string): Promise<string[]>;
  /** Present only on the demo provider. */
  readonly demo?: boolean;
}

/**
 * Build a configured provider for an integration row + decrypted token.
 * Demo mode (HOME_DEMO_MODE or a `demo_*` token) returns the fixture-backed
 * provider; its read operations ignore the integration kind.
 */
export async function getGitProvider(
  integration: Pick<Integration, "kind" | "baseUrl">,
  token: string | null,
  deps: GitProviderDeps & { demo?: boolean } = {},
): Promise<GitProvider> {
  const wantDemo = deps.demo ?? (isDemoMode() || (token ?? "").startsWith("demo_"));
  if (wantDemo) {
    const p = new DemoGitProvider();
    await p.configure({ kind: "github", token: token ?? "demo" });
    return p;
  }
  if (!token) {
    throw new ServiceError(400, "This integration has no saved token.", {
      code: "no_token",
      hint: "Update the token in Settings › Integrations, then try again.",
    });
  }
  const kind = integration.kind as GitProviderKind;
  let p: GitProvider;
  switch (kind) {
    case "github":
      p = new GitHubProvider(deps);
      break;
    case "gitea":
      p = new GiteaProvider(deps);
      break;
    case "gitlab":
      p = new GitLabProvider(deps);
      break;
    case "gitbucket":
      p = new GitBucketProvider(deps);
      break;
    default:
      throw new ServiceError(400, `${String(integration.kind)} is not a git provider.`, { code: "not_git_provider" });
  }
  await p.configure({ kind, baseUrl: integration.baseUrl ?? undefined, token });
  return p;
}
