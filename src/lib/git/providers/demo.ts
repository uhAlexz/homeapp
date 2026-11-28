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
import { DEMO_REPOS, demoBranch, findDemoRepo, type DemoRepoFixture } from "../fixtures";
import { verifyHmacSha256 } from "./shared";

/**
 * In-memory provider for demo mode: serves the fixture repos in
 * `../fixtures.ts`, "clones" by materialising files (see checkout.ts) and
 * signs demo webhooks like GitHub (sha256=<HMAC hex>).
 */
export class DemoGitProvider implements GitProviderAdapter {
  readonly id = "demo";
  readonly kind = "github" as const; // presentation-only; real kind kept on the integration row
  readonly displayName = "Demo git";
  readonly demo = true;

  private config: GitProviderConfig = { kind: "github", token: "" };

  async configure(config: GitProviderConfig): Promise<void> {
    this.config = config;
  }

  async healthCheck(_ctx?: AdapterContext): Promise<AdapterHealth> {
    return { ok: true, checkedAt: new Date().toISOString() };
  }

  fixture(fullName: string): DemoRepoFixture {
    const r = findDemoRepo(fullName);
    if (!r) {
      throw new ServiceError(404, `The repository ${fullName} does not exist.`, {
        code: "not_found",
        hint: `Demo mode only has: ${DEMO_REPOS.map((d) => d.fullName).join(", ")}.`,
      });
    }
    return r;
  }

  private mapRepo(r: DemoRepoFixture): Repository {
    return {
      id: r.fullName,
      fullName: r.fullName,
      name: r.fullName.split("/")[1],
      owner: r.fullName.split("/")[0],
      private: r.private,
      defaultBranch: r.defaultBranch,
      cloneUrl: r.cloneUrl,
      webUrl: r.webUrl,
      updatedAt: r.updatedAt,
    };
  }

  async listRepositories(cursor?: string, query?: string): Promise<Paginated<Repository>> {
    const q = query?.trim().toLowerCase();
    const items = DEMO_REPOS.filter((r) => !q || r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)).map((r) => this.mapRepo(r));
    const page = Math.max(1, Number(cursor) || 1);
    const per = 50;
    return { items: items.slice((page - 1) * per, page * per), nextCursor: page * per < items.length ? String(page + 1) : undefined };
  }

  async getRepository(fullName: string): Promise<Repository> {
    return this.mapRepo(this.fixture(fullName));
  }

  async listBranches(fullName: string): Promise<Branch[]> {
    return this.fixture(fullName).branches.map((b) => ({ name: b.name, commitSha: b.sha, protected: b.name === "main" }));
  }

  async getLatestCommit(fullName: string, branch: string): Promise<Commit> {
    const r = this.fixture(fullName);
    const b = demoBranch(r, branch);
    if (!b) {
      throw new ServiceError(404, `The branch ${branch} does not exist in ${fullName}.`, {
        code: "not_found",
        hint: `Branches here: ${r.branches.map((x) => x.name).join(", ")}.`,
      });
    }
    return { sha: b.sha, message: b.message, author: b.author, authoredAt: b.date, url: `${r.webUrl}/commit/${b.sha}` };
  }

  async getFile(fullName: string, path: string, ref?: string): Promise<GitFile> {
    const r = this.fixture(fullName);
    const content = r.files[path];
    if (content === undefined) {
      throw new ServiceError(404, `${path} does not exist in ${fullName}.`, {
        code: "not_found",
        hint: "Pick a different file, or type the path yourself.",
      });
    }
    return { path, ref: ref ?? r.defaultBranch, sha: demoBranch(r, ref ?? r.defaultBranch)?.sha ?? "", content, size: Buffer.byteLength(content) };
  }

  async listYamlFiles(fullName: string, _ref: string): Promise<string[]> {
    return Object.keys(this.fixture(fullName).files).filter((p) => /\.ya?ml$/i.test(p));
  }

  async createWebhook(fullName: string, input: WebhookInput): Promise<Webhook> {
    this.fixture(fullName);
    return { id: `demo-hook-${fullName.replace("/", "-")}`, url: input.url, events: input.events, active: input.active ?? true, createdAt: new Date().toISOString() };
  }

  async deleteWebhook(fullName: string, _id: string): Promise<void> {
    this.fixture(fullName);
  }

  verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
    return verifyHmacSha256(payload, signature, secret);
  }
}
