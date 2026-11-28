import { eq } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { stacks, type Stack } from "@/lib/db/schema";
import { enqueueDeployment } from "@/lib/deploy/engine";
import { ServiceError } from "@/lib/errors";
import { decryptSecret } from "@/lib/secrets";
import type { GitProviderKind } from "@/lib/adapters/git";
import { verifyHmacSha256, verifyPlainToken } from "./providers/shared";

/**
 * Git webhook intake: verify the provider signature, only react to pushes on
 * the stack's branch, then enqueue a git_push deployment. Written as a plain
 * service (no Next types) so unit tests can call it directly.
 *
 * Rate limited per stack — a push storm (or a replayed request) can enqueue at
 * most one deployment per WINDOW_MS; extra valid requests are still verified
 * but get a 429.
 */

const WINDOW_MS = 30_000;

const g = globalThis as unknown as { __homeGitWebhook?: Map<string, number> };
function bucket(): Map<string, number> {
  g.__homeGitWebhook ??= new Map();
  return g.__homeGitWebhook;
}

/** Test hook. */
export function resetGitWebhookBucket(): void {
  g.__homeGitWebhook?.clear();
}

export interface WebhookDeps {
  db?: Db;
  now?: () => number;
}

export type WebhookOutcome =
  | { status: 200; deploymentId: string }
  | { status: 202; ignored: true; reason: string }
  | { status: 400 | 401 | 404 | 409 | 429; error: string; code: string; hint?: string };

/** Headers read from the request; NextRequest headers pass through `get()`. */
export interface WebhookRequest {
  payload: string;
  headers: {
    event?: string | null;
    githubSignature?: string | null; // X-Hub-Signature-256
    giteaSignature?: string | null; // X-Gitea-Signature / X-Forgejo-Signature
    gitlabToken?: string | null; // X-Gitlab-Token
  };
}

function signatureOk(kind: GitProviderKind, payload: string, headers: WebhookRequest["headers"], secret: string): boolean {
  if (kind === "gitlab") {
    return headers.gitlabToken ? verifyPlainToken(headers.gitlabToken, secret) : false;
  }
  const sig = headers.githubSignature ?? headers.giteaSignature;
  return sig ? verifyHmacSha256(payload, sig, secret) : false;
}

/** git ref of the pushed branch across providers (GitHub/Gitea/GitLab/GitBucket all use payload.ref). */
function pushedBranch(payload: unknown): string | null {
  const ref = (payload as Record<string, unknown> | null)?.ref;
  if (typeof ref !== "string") return null;
  const m = /^refs\/heads\/(.+)$/.exec(ref);
  return m ? m[1] : null;
}

interface HeadCommit {
  sha: string | null;
  message: string | null;
  author: string | null;
}

function headCommit(payload: unknown): HeadCommit {
  const j = (payload ?? {}) as Record<string, unknown>;
  const hc = (j.head_commit ?? null) as Record<string, unknown> | null;
  const commits = Array.isArray(j.commits) ? (j.commits as Record<string, unknown>[]) : [];
  const c = hc ?? commits[commits.length - 1] ?? null;
  if (!c) return { sha: null, message: null, author: null };
  const author = (c.author ?? {}) as Record<string, unknown>;
  return {
    sha: typeof c.id === "string" ? c.id : typeof c.sha === "string" ? c.sha : null,
    message: typeof c.message === "string" ? c.message.split("\n", 1)[0].trim() : null,
    author: typeof author.name === "string" ? author.name : null,
  };
}

const PUSH_EVENTS = new Set(["push", "Push Hook", "push_hook"]);

export async function handleGitWebhook(stackId: string, req: WebhookRequest, deps: WebhookDeps = {}): Promise<WebhookOutcome> {
  const db = deps.db ?? getDb();
  const rows = await db.select().from(stacks).where(eq(stacks.id, stackId)).limit(1);
  const stack: Stack | undefined = rows[0];
  if (!stack || stack.source !== "git" || !stack.git) {
    return { status: 404, error: "This stack does not exist or is not connected to Git.", code: "not_found" };
  }
  const git = stack.git;

  const secretEnc = git.webhookSecretEnc;
  if (!secretEnc) {
    return {
      status: 409,
      error: "This stack has no webhook secret.",
      code: "no_secret",
      hint: "Rotate the webhook secret from the stack's Git card, then update the hook.",
    };
  }
  let secret: string;
  try {
    secret = decryptSecret(secretEnc);
  } catch {
    return {
      status: 409,
      error: "The stored webhook secret can no longer be decrypted.",
      code: "secret_undecryptable",
      hint: "Rotate the webhook secret from the stack's Git card, then update the hook.",
    };
  }

  const kind = git.integrationId ? await integrationKind(db, git.integrationId) : "github";
  if (!signatureOk(kind, req.payload, req.headers, secret)) {
    return {
      status: 401,
      error: "The webhook signature does not match.",
      code: "bad_signature",
      hint: "Check that the hook's secret matches the one on the stack's Git card (or rotate it).",
    };
  }

  const event = req.headers.event ?? "push";
  if (!PUSH_EVENTS.has(event)) {
    return { status: 202, ignored: true, reason: `Home only reacts to push events (got "${event}").` };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(req.payload);
  } catch {
    return { status: 400, error: "The webhook body is not valid JSON.", code: "invalid_json" };
  }

  const branch = pushedBranch(payload);
  if (branch !== git.branch) {
    return {
      status: 202,
      ignored: true,
      reason: branch ? `Push was to ${branch}; this stack deploys ${git.branch}.` : "Not a branch push.",
    };
  }

  if (!git.autoDeploy) {
    return { status: 202, ignored: true, reason: "Auto-deploy is off for this stack. Turn it on in the stack's Git card." };
  }

  const now = deps.now?.() ?? Date.now();
  const last = bucket().get(stackId);
  if (last !== undefined && now - last < WINDOW_MS) {
    return {
      status: 429,
      error: "A deployment was already triggered a few seconds ago.",
      code: "rate_limited",
      hint: "Wait for the current deployment to finish; pushes queue one deployment at a time.",
    };
  }
  bucket().set(stackId, now);

  const head = headCommit(payload);
  const deployment = await enqueueDeployment(
    {
      stackId,
      trigger: "git_push",
      action: "deploy",
      meta: {
        commitSha: head.sha,
        commitMessage: head.message,
        summary: head.sha ? `Deployed on push (${head.sha.slice(0, 7)})` : "Deployed on push",
      },
    },
    { db },
  );
  return { status: 200, deploymentId: deployment.id };
}

/** Kind of the stack's git integration for signature scheme selection; defaults to GitHub-style HMAC. */
async function integrationKind(db: Db, integrationId: string): Promise<GitProviderKind> {
  const { integrations } = await import("@/lib/db/schema");
  const rows = await db.select({ kind: integrations.kind }).from(integrations).where(eq(integrations.id, integrationId)).limit(1);
  const k = rows[0]?.kind;
  return k === "gitea" || k === "gitlab" || k === "gitbucket" ? k : "github";
}

/** Public URL of a stack's webhook (path only when HOME_PUBLIC_URL is unset). */
export function webhookUrlFor(stackId: string): { path: string; url: string | null } {
  const p = `/api/webhooks/git/${stackId}`;
  const base = process.env.HOME_PUBLIC_URL?.replace(/\/+$/, "");
  return { path: p, url: base ? `${base}${p}` : null };
}

/** Thrown only for programmer misuse — ServiceError carries API-mapped errors. */
export function assertWebhookSecret(git: Stack["git"]): asserts git is NonNullable<Stack["git"]> {
  if (!git) throw new ServiceError(400, "This stack is not connected to Git.", { code: "not_git" });
}
