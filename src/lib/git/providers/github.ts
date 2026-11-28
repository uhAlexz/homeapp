import type { AdapterContext, AdapterHealth, Paginated } from "@/lib/adapters/common";
import type {
  Branch,
  Commit,
  GitFile,
  GitProviderAdapter,
  GitProviderConfig,
  GitProviderKind,
  Repository,
  Webhook,
  WebhookInput,
} from "@/lib/adapters/git";
import { ServiceError } from "@/lib/errors";
import {
  apiJson,
  asArray,
  asBool,
  asRecord,
  asStr,
  decodeBase64Content,
  bodyMessage,
  networkError,
  providerError,
  verifyHmacSha256,
  type GitProviderDeps,
} from "./shared";

/**
 * GitHub (github.com and GitHub Enterprise Server via `<base>/api/v3`).
 * GitBucket reuses this shape with a different API root + auth scheme.
 */
export class GitHubProvider implements GitProviderAdapter {
  readonly id: string = "github";
  readonly kind: GitProviderKind = "github";
  readonly displayName: string = "GitHub";
  /** Extra surface beyond the adapter contract (tree listing). */
  readonly supportsTree = true;

  protected config: GitProviderConfig = { kind: "github", token: "" };
  protected f: typeof fetch;

  constructor(deps: GitProviderDeps = {}) {
    this.f = deps.fetch ?? fetch;
  }

  async configure(config: GitProviderConfig): Promise<void> {
    this.config = config;
  }

  /** API root: api.github.com, or `<base>/api/v3` for a self-hosted server. */
  protected apiBase(): string {
    const base = this.config.baseUrl?.replace(/\/+$/, "");
    if (!base || /^https:\/\/(api\.)?github\.com$/i.test(base) || /^https:\/\/(www\.)?github\.com$/i.test(base)) {
      return "https://api.github.com";
    }
    return `${base}/api/v3`;
  }

  /** Public web URL of the server (for repo links). */
  webBase(): string {
    const base = this.config.baseUrl?.replace(/\/+$/, "");
    return base && !/^https:\/\/(api\.)?github\.com$/i.test(base) ? base : "https://github.com";
  }

  protected headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.config.token}`,
      "x-github-api-version": "2022-11-28",
    };
  }

  protected async get(url: string, context: string) {
    let r;
    try {
      r = await apiJson(this.f, url, { headers: this.headers() });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!r.res.ok) throw this.mapError(r.res.status, r.json, context);
    return r;
  }

  protected mapError(status: number, json: unknown, context: string): ServiceError {
    const msg = bodyMessage(json);
    const e = providerError(status, this.kind, context);
    if (msg && (status === 404 || status === 409)) e.message = msg;
    return e;
  }

  async healthCheck(_ctx?: AdapterContext): Promise<AdapterHealth> {
    try {
      await this.get(`${this.apiBase()}/user`, "your account");
      return { ok: true, checkedAt: new Date().toISOString() };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Check failed", checkedAt: new Date().toISOString() };
    }
  }

  protected mapRepo(j: unknown): Repository {
    const r = asRecord(j);
    const owner = asRecord(r.owner);
    const fullName = asStr(r.full_name) || `${asStr(owner.login)}/${asStr(r.name)}`;
    return {
      id: asStr(r.id) || fullName,
      fullName,
      name: asStr(r.name) || fullName.split("/")[1] || fullName,
      owner: asStr(owner.login) || fullName.split("/")[0] || "",
      private: asBool(r.private),
      defaultBranch: asStr(r.default_branch) || "main",
      cloneUrl: asStr(r.clone_url),
      webUrl: asStr(r.html_url) || `${this.webBase()}/${fullName}`,
      updatedAt: asStr(r.updated_at) || new Date().toISOString(),
    };
  }

  async listRepositories(cursor?: string, query?: string): Promise<Paginated<Repository>> {
    const page = Math.max(1, Number(cursor) || 1);
    const per = 50;
    if (query?.trim()) {
      const q = `${query.trim()} in:name,description`;
      const r = await this.get(`${this.apiBase()}/search/repositories?q=${encodeURIComponent(q)}&per_page=${per}&page=${page}&sort=updated`, "repositories");
      const j = asRecord(r.json);
      const total = Number(j.total_count) || 0;
      return { items: asArray(j.items).map((x) => this.mapRepo(x)), nextCursor: page * per < total ? String(page + 1) : undefined };
    }
    const r = await this.get(`${this.apiBase()}/user/repos?per_page=${per}&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`, "repositories");
    const items = asArray(r.json).map((x) => this.mapRepo(x));
    const link = r.res.headers.get("link") ?? "";
    const hasNext = link.includes('rel="next"') || items.length === per;
    return { items, nextCursor: hasNext ? String(page + 1) : undefined };
  }

  async getRepository(fullName: string): Promise<Repository> {
    const r = await this.get(`${this.apiBase()}/repos/${fullName}`, `the repository ${fullName}`);
    return this.mapRepo(r.json);
  }

  async listBranches(fullName: string): Promise<Branch[]> {
    const r = await this.get(`${this.apiBase()}/repos/${fullName}/branches?per_page=100`, `the repository ${fullName}`);
    return asArray(r.json).map((x) => {
      const b = asRecord(x);
      return { name: asStr(b.name), commitSha: asStr(asRecord(b.commit).sha), protected: asBool(b.protected) };
    });
  }

  async getLatestCommit(fullName: string, branch: string): Promise<Commit> {
    const r = await this.get(`${this.apiBase()}/repos/${fullName}/commits/${encodeURIComponent(branch)}`, `the branch ${branch}`);
    const c = asRecord(r.json);
    const commit = asRecord(c.commit);
    const author = asRecord(commit.author);
    return {
      sha: asStr(c.sha),
      message: asStr(commit.message),
      author: asStr(author.name),
      authoredAt: asStr(author.date),
      url: asStr(c.html_url) || undefined,
    };
  }

  async getFile(fullName: string, path: string, ref?: string): Promise<GitFile> {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const r = await this.get(`${this.apiBase()}/repos/${fullName}/contents/${path.split("/").map(encodeURIComponent).join("/")}${q}`, `${path} in ${fullName}`);
    const j = asRecord(r.json);
    if (asStr(j.type) === "dir") throw new ServiceError(400, `${path} is a directory, not a file.`, { code: "not_a_file" });
    const { content, size, sha } = decodeBase64Content(j);
    return { path, ref: ref ?? "", sha: sha ?? "", content, size };
  }

  /** All .y(a)ml file paths in the repo at `ref` (full recursive tree). */
  async listYamlFiles(fullName: string, ref: string): Promise<string[]> {
    const r = await this.get(`${this.apiBase()}/repos/${fullName}/git/trees/${encodeURIComponent(ref)}?recursive=1`, `the repository ${fullName}`);
    const tree = asArray(asRecord(r.json).tree);
    return tree
      .map((x) => asRecord(x))
      .filter((x) => asStr(x.type) === "blob")
      .map((x) => asStr(x.path))
      .filter((p) => /\.ya?ml$/i.test(p));
  }

  async createWebhook(fullName: string, input: WebhookInput): Promise<Webhook> {
    let r;
    try {
      r = await apiJson(this.f, `${this.apiBase()}/repos/${fullName}/hooks`, {
        method: "POST",
        headers: this.headers(),
        body: {
          name: "web",
          active: input.active ?? true,
          events: input.events,
          config: { url: input.url, content_type: "json", secret: input.secret, insecure_ssl: "0" },
        },
      });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!r.res.ok) throw this.mapError(r.res.status, r.json, `a webhook on ${fullName}`);
    const h = asRecord(r.json);
    return {
      id: asStr(h.id),
      url: asStr(asRecord(h.config).url) || input.url,
      events: asArray(h.events).map(String) as Webhook["events"],
      active: asBool(h.active),
      createdAt: asStr(h.created_at) || new Date().toISOString(),
    };
  }

  async deleteWebhook(fullName: string, id: string): Promise<void> {
    let res: Response;
    try {
      res = await this.f(`${this.apiBase()}/repos/${fullName}/hooks/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { ...this.headers(), "user-agent": "Home (self-hosted)" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!res.ok && res.status !== 404) throw this.mapError(res.status, null, `the webhook on ${fullName}`);
  }

  verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
    return verifyHmacSha256(payload, signature, secret);
  }
}
