import type { ModuleAdapter, Paginated } from "./common";

export type GitProviderKind = "github" | "gitea" | "gitlab" | "gitbucket";

export interface GitProviderConfig {
  kind: GitProviderKind;
  /** Required for self-hosted providers. */
  baseUrl?: string;
  token: string;
  owner?: string;
}

export interface Repository {
  id: string;
  /** "owner/name". */
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
  webUrl: string;
  updatedAt: string;
}

export interface Branch {
  name: string;
  commitSha: string;
  protected: boolean;
}

export interface Commit {
  sha: string;
  message: string;
  author: string;
  authoredAt: string;
  url?: string;
}

export type WebhookEvent = "push" | "pull_request" | "tag";

export interface WebhookInput {
  url: string;
  events: WebhookEvent[];
  secret: string;
  active?: boolean;
}

export interface Webhook {
  id: string;
  url: string;
  events: WebhookEvent[];
  active: boolean;
  createdAt: string;
}

export interface GitFile {
  path: string;
  ref: string;
  sha: string;
  /** Decoded UTF-8 content. */
  content: string;
  size: number;
}

export interface GitProviderAdapter extends ModuleAdapter<GitProviderConfig> {
  readonly kind: GitProviderKind;
  listRepositories(cursor?: string): Promise<Paginated<Repository>>;
  getRepository(fullName: string): Promise<Repository>;
  listBranches(fullName: string): Promise<Branch[]>;
  getLatestCommit(fullName: string, branch: string): Promise<Commit>;
  getFile(fullName: string, path: string, ref?: string): Promise<GitFile>;
  createWebhook(fullName: string, input: WebhookInput): Promise<Webhook>;
  deleteWebhook(fullName: string, id: string): Promise<void>;
  /** Must use a constant-time comparison. */
  verifyWebhookSignature(payload: string, signature: string, secret: string): boolean;
}
