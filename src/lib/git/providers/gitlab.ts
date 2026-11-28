import type { AdapterContext, AdapterHealth, Paginated } from "@/lib/adapters/common";
import type {
  Branch,
  Commit,
  GitFile,
  GitProviderAdapter,
  GitProviderConfig,
  Repository,
  Webhook,
  WebhookInput,
} from "@/lib/adapters/git";
import {
  apiJson,
  asArray,
  asBool,
  asRecord,
  asStr,
  decodeBase64Content,
  networkError,
  providerError,
  verifyPlainToken,
  type GitProviderDeps,
} from "./shared";

/**
 * GitLab at `<base>/api/v4` (gitlab.com or self-hosted).
 * Auth: `PRIVATE-TOKEN` header. Webhook check: `X-Gitlab-Token` plain compare.
 */
export class GitLabProvider implements GitProviderAdapter {
  readonly id = "gitlab";
  readonly kind = "gitlab" as const;
  readonly displayName = "GitLab";

  private config: GitProviderConfig = { kind: "gitlab", token: "" };
  private f: typeof fetch;

  constructor(deps: GitProviderDeps = {}) {
    this.f = deps.fetch ?? fetch;
  }

  async configure(config: GitProviderConfig): Promise<void> {
    this.config = config;
  }

  private apiBase(): string {
    const base = this.config.baseUrl?.replace(/\/+$/, "");
    return `${!base || /^https:\/\/(www\.)?gitlab\.com$/i.test(base) ? "https://gitlab.com" : base}/api/v4`;
  }

  private headers(): Record<string, string> {
    return { "private-token": this.config.token };
  }

  private async get(url: string, context: string) {
    let r;
    try {
      r = await apiJson(this.f, url, { headers: this.headers() });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!r.res.ok) throw providerError(r.res.status, this.kind, context);
    return r;
  }

  /** `group/project` → `group%2Fproject`, or numeric project id. */
  private pid(fullName: string): string {
    return encodeURIComponent(fullName);
  }

  async healthCheck(_ctx?: AdapterContext): Promise<AdapterHealth> {
    try {
      await this.get(`${this.apiBase()}/user`, "your account");
      return { ok: true, checkedAt: new Date().toISOString() };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Check failed", checkedAt: new Date().toISOString() };
    }
  }

  private mapRepo(j: unknown): Repository {
    const r = asRecord(j);
    const ns = asRecord(r.namespace);
    const fullName = asStr(r.path_with_namespace);
    const base = this.config.baseUrl?.replace(/\/+$/, "") || "https://gitlab.com";
    return {
      id: asStr(r.id) || fullName,
      fullName,
      name: asStr(r.path) || fullName.split("/").pop() || fullName,
      owner: asStr(ns.full_path) || fullName.split("/")[0] || "",
      private: asStr(r.visibility) === "private",
      defaultBranch: asStr(r.default_branch) || "main",
      cloneUrl: asStr(r.http_url_to_repo),
      webUrl: asStr(r.web_url) || `${base}/${fullName}`,
      updatedAt: asStr(r.last_activity_at) || new Date().toISOString(),
    };
  }

  async listRepositories(cursor?: string, query?: string): Promise<Paginated<Repository>> {
    const page = Math.max(1, Number(cursor) || 1);
    const per = 50;
    const q = query?.trim();
    const url = `${this.apiBase()}/projects?membership=true&per_page=${per}&page=${page}&order_by=last_activity_at${q ? `&search=${encodeURIComponent(q)}` : ""}`;
    const r = await this.get(url, "repositories");
    const items = asArray(r.json).map((x) => this.mapRepo(x));
    const nextHeader = r.res.headers.get("x-next-page");
    return { items, nextCursor: nextHeader ? nextHeader : items.length === per ? String(page + 1) : undefined };
  }

  async getRepository(fullName: string): Promise<Repository> {
    const r = await this.get(`${this.apiBase()}/projects/${this.pid(fullName)}`, `the repository ${fullName}`);
    return this.mapRepo(r.json);
  }

  async listBranches(fullName: string): Promise<Branch[]> {
    const r = await this.get(`${this.apiBase()}/projects/${this.pid(fullName)}/repository/branches?per_page=100`, `the repository ${fullName}`);
    return asArray(r.json).map((x) => {
      const b = asRecord(x);
      return { name: asStr(b.name), commitSha: asStr(asRecord(b.commit).id), protected: asBool(b.protected) };
    });
  }

  async getLatestCommit(fullName: string, branch: string): Promise<Commit> {
    const r = await this.get(`${this.apiBase()}/projects/${this.pid(fullName)}/repository/branches/${encodeURIComponent(branch)}`, `the branch ${branch}`);
    const b = asRecord(r.json);
    const commit = asRecord(b.commit);
    return {
      sha: asStr(commit.id),
      message: asStr(commit.message),
      author: asStr(commit.author_name),
      authoredAt: asStr(commit.authored_date) || asStr(commit.committed_date),
      url: asStr(commit.web_url) || undefined,
    };
  }

  async getFile(fullName: string, path: string, ref?: string): Promise<GitFile> {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const r = await this.get(`${this.apiBase()}/projects/${this.pid(fullName)}/repository/files/${encodeURIComponent(path)}${q}`, `${path} in ${fullName}`);
    const { content, size, sha } = decodeBase64Content(r.json);
    return { path, ref: ref ?? "", sha: sha ?? "", content, size };
  }

  /** All .y(a)ml paths in the repo at `ref` (recursive repository tree). */
  async listYamlFiles(fullName: string, ref: string): Promise<string[]> {
    const paths: string[] = [];
    for (let page = 1; page <= 10; page++) {
      const r = await this.get(`${this.apiBase()}/projects/${this.pid(fullName)}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${encodeURIComponent(ref)}`, `the repository ${fullName}`);
      const items = asArray(r.json)
        .map((x) => asRecord(x))
        .filter((x) => asStr(x.type) === "blob")
        .map((x) => asStr(x.path))
        .filter((p) => /\.ya?ml$/i.test(p));
      paths.push(...items);
      if (!r.res.headers.get("x-next-page") && asArray(r.json).length < 100) break;
    }
    return paths;
  }

  async createWebhook(fullName: string, input: WebhookInput): Promise<Webhook> {
    let r;
    try {
      r = await apiJson(this.f, `${this.apiBase()}/projects/${this.pid(fullName)}/hooks`, {
        method: "POST",
        headers: this.headers(),
        body: {
          url: input.url,
          token: input.secret,
          push_events: input.events.includes("push"),
          merge_requests_events: input.events.includes("pull_request"),
          enable_ssl_verification: true,
        },
      });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!r.res.ok) throw providerError(r.res.status, this.kind, `a webhook on ${fullName}`);
    const h = asRecord(r.json);
    return {
      id: asStr(h.id),
      url: asStr(h.url) || input.url,
      events: input.events,
      active: asBool(h.push_events) || input.active !== false,
      createdAt: asStr(h.created_at) || new Date().toISOString(),
    };
  }

  async deleteWebhook(fullName: string, id: string): Promise<void> {
    let res: Response;
    try {
      res = await this.f(`${this.apiBase()}/projects/${this.pid(fullName)}/hooks/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { ...this.headers(), "user-agent": "Home (self-hosted)" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!res.ok && res.status !== 404) throw providerError(res.status, this.kind, `the webhook on ${fullName}`);
  }

  /** GitLab sends the hook token verbatim in X-Gitlab-Token. */
  verifyWebhookSignature(_payload: string, signature: string, secret: string): boolean {
    return verifyPlainToken(signature, secret);
  }
}
