import { promises as fsp } from "node:fs";
import nodeFs from "node:fs";
import path from "node:path";
import git from "isomorphic-git";
import http from "isomorphic-git/http/node";
import type { GitProviderKind } from "@/lib/adapters/git";
import { ServiceError } from "@/lib/errors";
import { findDemoRepo } from "./fixtures";
import { PROVIDER_LABEL } from "./providers/shared";

/**
 * Checks out a repo's branch into `<stackDir>/src` (wipe + fresh shallow clone —
 * correct across branch switches and force pushes, and cheap for compose repos).
 * `.env` files inside the checkout survive the wipe: they are read before the
 * delete and written back afterwards, and `.gitignore` keeps them untracked.
 */

export interface CheckoutOptions {
  /** Managed stack dir; the repo lands in `<stackDir>/src`. */
  stackDir: string;
  /** Repo-root-relative path of the compose file (posix separators). */
  composeFile: string;
  cloneUrl: string;
  branch: string;
  token: string | null;
  kind: GitProviderKind;
  /** "owner/name" — demo fixture lookup. */
  repoFullName: string;
  /** Force the fixture materialiser (demo mode), skipping network entirely. */
  demo?: boolean;
  log?: (line: string) => void;
}

export interface CheckoutResult {
  sha: string;
  message: string;
  author: string;
  date: string;
  /** `<stackDir>/src` */
  srcDir: string;
  /** Absolute path of the compose file inside the checkout. */
  composePath: string;
}

export function srcDirFor(stackDir: string): string {
  return path.join(stackDir, "src");
}

export function composePathFor(stackDir: string, composeFile: string): string {
  return path.join(srcDirFor(stackDir), ...composeFile.split("/"));
}

/** Where getStackEnv looks: dirname(composePath)/.env */
export function envPathFor(stackDir: string, composeFile: string): string {
  return path.join(path.dirname(composePathFor(stackDir, composeFile)), ".env");
}

const GITIGNORE_ENV_LINE = "# home-managed secrets\n.env\n.env.*\n";

function gitAuth(kind: GitProviderKind, token: string): { username: string; password?: string } {
  switch (kind) {
    case "gitlab":
      return { username: "oauth2", password: token };
    case "gitea":
      return { username: token };
    default:
      // GitHub + GitBucket: token-as-password works with any username;
      // "x-access-token" is the GitHub convention.
      return { username: "x-access-token", password: token };
  }
}

/** `.env` paths to keep across a checkout: stack root + the compose file's dir. */
function preservedEnvPaths(srcDir: string, composeFile: string): string[] {
  const envInComposeDir = path.join(srcDir, ...composeFile.split("/").slice(0, -1), ".env");
  const envAtRoot = path.join(srcDir, ".env");
  return envInComposeDir === envAtRoot ? [envAtRoot] : [envAtRoot, envInComposeDir];
}

async function stashEnvFiles(srcDir: string, composeFile: string): Promise<Map<string, string>> {
  const kept = new Map<string, string>();
  for (const p of preservedEnvPaths(srcDir, composeFile)) {
    try {
      kept.set(p, await fsp.readFile(p, "utf8"));
    } catch {
      /* absent */
    }
  }
  return kept;
}

async function restoreEnvFiles(kept: Map<string, string>): Promise<void> {
  for (const [p, content] of kept) {
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, content, { encoding: "utf8", mode: 0o600 });
  }
}

async function ensureGitignoreCoversEnv(srcDir: string): Promise<void> {
  const gi = path.join(srcDir, ".gitignore");
  let text = "";
  try {
    text = await fsp.readFile(gi, "utf8");
  } catch {
    /* absent */
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes(".env") || lines.includes(".env.*") || lines.includes("*.env")) return;
  const out = (text.endsWith("\n") || text === "" ? text : `${text}\n`) + GITIGNORE_ENV_LINE;
  await fsp.writeFile(gi, out, "utf8");
}

function mapCloneError(err: unknown, opts: CheckoutOptions): ServiceError {
  const label = PROVIDER_LABEL[opts.kind] ?? "The provider";
  const e = err as { code?: string; data?: { statusCode?: number }; message?: string };
  const status = e?.data?.statusCode;
  if (status === 401 || status === 403) {
    return new ServiceError(401, `${label} rejected the saved token during clone.`, {
      code: "bad_token",
      hint: "Reconnect the provider in Settings › Integrations, then redeploy.",
    });
  }
  if (status === 404 || e?.code === "NotFoundError") {
    return new ServiceError(404, `${label} cannot find ${opts.repoFullName}@${opts.branch}.`, {
      code: "not_found",
      hint: "The repository or branch may have been deleted, or the token lost access. Check the stack's Git settings.",
    });
  }
  return new ServiceError(502, `The clone of ${opts.repoFullName} failed: ${e?.message ?? String(err)}`, {
    code: "clone_failed",
    hint: "Check that Home can reach the git server, then try again.",
  });
}

/** Materialise a demo fixture repo (no .git dir — demo checkouts are fake). */
async function demoCheckout(srcDir: string, opts: CheckoutOptions): Promise<CheckoutResult> {
  const repo = findDemoRepo(opts.repoFullName);
  if (!repo) {
    throw new ServiceError(404, `The repository ${opts.repoFullName} does not exist.`, { code: "not_found" });
  }
  const branch = repo.branches.find((b) => b.name === opts.branch);
  if (!branch) {
    throw new ServiceError(404, `The branch ${opts.branch} does not exist in ${opts.repoFullName}.`, {
      code: "not_found",
      hint: `Branches here: ${repo.branches.map((b) => b.name).join(", ")}.`,
    });
  }
  for (const [rel, content] of Object.entries(repo.files)) {
    const p = path.join(srcDir, ...rel.split("/"));
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, content, "utf8");
  }
  return { sha: branch.sha, message: branch.message, author: branch.author, date: branch.date, srcDir, composePath: composePathFor(opts.stackDir, opts.composeFile) };
}

export async function checkoutStackRepo(opts: CheckoutOptions): Promise<CheckoutResult> {
  const srcDir = srcDirFor(opts.stackDir);
  const kept = await stashEnvFiles(srcDir, opts.composeFile);

  await fsp.rm(srcDir, { recursive: true, force: true });
  await fsp.mkdir(srcDir, { recursive: true });

  let result: CheckoutResult;
  if (opts.demo) {
    result = await demoCheckout(srcDir, opts);
  } else {
    try {
      opts.log?.(`Cloning ${opts.repoFullName}@${opts.branch}…`);
      await git.clone({
        fs: nodeFs,
        http,
        dir: srcDir,
        url: opts.cloneUrl,
        ref: opts.branch,
        singleBranch: true,
        depth: 1,
        ...(opts.token ? { onAuth: () => gitAuth(opts.kind, opts.token!) } : {}),
      });
      const sha = await git.resolveRef({ fs: nodeFs, dir: srcDir, ref: "HEAD" });
      const { commit } = await git.readCommit({ fs: nodeFs, dir: srcDir, oid: sha });
      result = {
        sha,
        message: commit.message.trim(),
        author: commit.author.name,
        date: new Date(commit.author.timestamp * 1000).toISOString(),
        srcDir,
        composePath: composePathFor(opts.stackDir, opts.composeFile),
      };
    } catch (err) {
      throw mapCloneError(err, opts);
    }
  }

  await ensureGitignoreCoversEnv(srcDir);
  await restoreEnvFiles(kept);

  try {
    const st = await fsp.stat(result.composePath);
    if (!st.isFile()) throw new Error("not a file");
  } catch {
    throw new ServiceError(400, `${opts.composeFile} was not found in ${opts.repoFullName}@${opts.branch}.`, {
      code: "compose_not_found",
      field: "composeFile",
      hint: "The file exists on the selected branch? Pick a different path in the stack's Git settings.",
    });
  }
  return result;
}
