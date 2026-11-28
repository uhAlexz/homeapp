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
import { ServiceError } from "@/lib/errors";
import {
  apiJson,
  asArray,
  asBool,
  asRecord,
  asStr,
  bodyMessage,
  decodeBase64Content,
  networkError,
  providerError,
  verifyHmacSha256,
  type GitProviderDeps,
} from "./shared";

/**
 * Gitea / Forgejo at `<base>/api/v1`. Auth: `Authorization: token <token>`.
 * Webhook signature: X-Gitea-Signature / X-Forgejo-Signature (hex HMAC-SHA256).
 */
export class GiteaProvider implements GitProviderAdapter {
  readonly id = "gitea";
  readonly kind = "gitea" as const;
  readonly displayName = "Gitea";

  private config: GitProviderConfig = { kind: "gitea", token: "" };
  private f: typeof fetch;

  constructor(deps: GitProviderDeps = {}) {
    this.f = deps.fetch ?? fetch;
  }

  async configure(config: GitProviderConfig): Promise<void> {
    this.config = config;
  }

  private apiBase(): string {
    return `${(this.config.baseUrl ?? "").replace(/\/+$/, "")}/api/v1`;
  }

  private headers(): Record<string, string> {
    return { authorization: `token ${this.config.token}` };
  }

  private async get(url: string, context: string) {
    let r;
    try {
      r = await apiJson(this.f, url, { headers: this.headers() });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!r.res.ok) throw this.mapError(r.res.status, r.json, context);
    return r;
  }

  private mapError(status: number, json: unknown, context: string): ServiceError {
    const msg = bodyMessage(json);
    const e = providerError(status, this.kind, context);
    if (msg && status === 404) e.message = msg;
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

  private mapRepo(j: unknown): Repository {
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
      webUrl: asStr(r.html_url) || `${(this.config.baseUrl ?? "").replace(/\/+$/, "")}/${fullName}`,
      updatedAt: asStr(r.updated_at) || new Date().toISOString(),
    };
  }

  async listRepositories(cursor?: string, query?: string): Promise<Paginated<Repository>> {
    const page = Math.max(1, Number(cursor) || 1);
    const per = 50;
    const q = query?.trim();
    const url = q
      ? `${this.apiBase()}/repos/search?q=${encodeURIComponent(q)}&limit=${per}&page=${page}`
      : `${this.apiBase()}/user/repos?limit=${per}&page=${page}`;
    const r = await this.get(url, "repositories");
    const j = asRecord(r.json);
    const items = (q ? asArray(j.data) : asArray(r.json)).map((x) => this.mapRepo(x));
    return { items, nextCursor: items.length === per ? String(page + 1) : undefined };
  }

  async getRepository(fullName: string): Promise<Repository> {
    const r = await this.get(`${this.apiBase()}/repos/${fullName}`, `the repository ${fullName}`);
    return this.mapRepo(r.json);
  }

  async listBranches(fullName: string): Promise<Branch[]> {
    const r = await this.get(`${this.apiBase()}/repos/${fullName}/branches?limit=100`, `the repository ${fullName}`);
    return asArray(r.json).map((x) => {
      const b = asRecord(x);
      return { name: asStr(b.name), commitSha: asStr(asRecord(b.commit).id), protected: asBool(b.protected) };
    });
  }

  async getLatestCommit(fullName: string, branch: string): Promise<Commit> {
    const r = await this.get(`${this.apiBase()}/repos/${fullName}/branches/${encodeURIComponent(branch)}`, `the branch ${branch}`);
    const b = asRecord(r.json);
    const commit = asRecord(b.commit);
    const author = asRecord(commit.author);
    return {
      sha: asStr(commit.id),
      message: asStr(commit.message),
      author: asStr(author.name),
      authoredAt: asStr(commit.timestamp) || asStr(author.timestamp),
      url: asStr(commit.url) || undefined,
    };
  }

  async getFile(fullName: string, path: string, ref?: string): Promise<GitFile> {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const r = await this.get(`${this.apiBase()}/repos/${fullName}/contents/${path.split("/").map(encodeURIComponent).join("/")}${q}`, `${path} in ${fullName}`);
    const { content, size, sha } = decodeBase64Content(r.json);
    return { path, ref: ref ?? "", sha: sha ?? "", content, size };
  }

  /** All .y(a)ml file paths in the repo at `ref` (recursive git tree). */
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
          type: "gitea",
          active: input.active ?? true,
          events: input.events,
          config: { url: input.url, content_type: "json", secret: input.secret },
        },
      });
    } catch (err) {
      throw networkError(err, this.kind, this.apiBase());
    }
    if (!r.res.ok) throw this.mapError(r.res.status, r.json, `a webhook on ${fullName}`);
    const h = asRecord(r.json);
    return {
      id: asStr(h.id),
      url: input.url,
      events: input.events,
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
    // Gitea/Forgejo send the bare hex digest; also accept a sha256= prefix.
    return verifyHmacSha256(payload, signature, secret);
  }
}
