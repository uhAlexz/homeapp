import type { Paginated } from "@/lib/adapters/common";
import type { Repository } from "@/lib/adapters/git";
import { GitHubProvider } from "./github";
import type { GitProviderDeps } from "./shared";

/**
 * GitBucket exposes a GitHub-compatible API at `<base>/api/v3` and the same
 * `token` auth scheme as Gitea. Repo search is filtered locally because the
 * GitBucket API has no search endpoint.
 */
export class GitBucketProvider extends GitHubProvider {
  readonly id = "gitbucket";
  readonly kind = "gitbucket" as const;
  readonly displayName = "GitBucket";

  constructor(deps: GitProviderDeps = {}) {
    super(deps);
  }

  protected apiBase(): string {
    return `${(this.config.baseUrl ?? "").replace(/\/+$/, "")}/api/v3`;
  }

  webBase(): string {
    return (this.config.baseUrl ?? "").replace(/\/+$/, "");
  }

  protected headers(): Record<string, string> {
    return { authorization: `token ${this.config.token}` };
  }

  /** No search endpoint on GitBucket: list the token's repos and filter by name. */
  async listRepositories(cursor?: string, query?: string): Promise<Paginated<Repository>> {
    const page = await super.listRepositories(cursor);
    if (!query?.trim()) return page;
    const q = query.trim().toLowerCase();
    return { ...page, items: page.items.filter((r) => r.fullName.toLowerCase().includes(q)) };
  }
}
