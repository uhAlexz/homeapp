import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { INTEGRATION_KINDS, integrations, type Integration, type IntegrationKind } from "@/lib/db/schema";
import { ServiceError } from "@/lib/errors";
import { decryptSecret, encryptSecret, secretHint } from "@/lib/secrets";
import { TOKEN_PAGES, verifyIntegration, type VerifyDeps, type VerifyResult } from "./verify";

/** Saved provider credentials. Tokens are encrypted at rest and never returned. */

export interface IntegrationView {
  id: string;
  kind: IntegrationKind;
  name: string;
  baseUrl: string | null;
  account: Record<string, unknown> | null;
  scopes: string[];
  status: "ok" | "error";
  lastCheckedAt: string | null;
  lastError: string | null;
  /** "…abcd" or "" when no secret is stored (e.g. Tailscale socket). */
  hint: string;
  hasSecret: boolean;
  tokenPage: string;
  createdAt: string;
  updatedAt: string;
}

const PROVIDER_LABEL: Record<IntegrationKind, string> = {
  github: "GitHub",
  gitea: "Gitea",
  gitlab: "GitLab",
  gitbucket: "GitBucket",
  cloudflare: "Cloudflare",
  tailscale: "Tailscale",
};

export function toIntegrationView(row: Integration): IntegrationView {
  let hint = "";
  let lastError = row.lastError;
  let status = row.status;
  if (row.secretEnc) {
    try {
      hint = secretHint(decryptSecret(row.secretEnc));
    } catch {
      status = "error";
      lastError = "The saved token can no longer be decrypted (the secret key changed). Paste the token again.";
    }
  }
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    baseUrl: row.baseUrl,
    account: row.account ?? null,
    scopes: row.scopes ?? [],
    status,
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    lastError,
    hint,
    hasSecret: !!row.secretEnc,
    tokenPage: TOKEN_PAGES[row.kind](row.baseUrl ?? undefined),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function verifyErrorToServiceError(res: Extract<VerifyResult, { ok: false }>): ServiceError {
  const e = res.error;
  return new ServiceError(e.status, e.message, {
    code: e.code,
    hint: e.missingScopes?.length ? `${e.hint ?? ""} Missing: ${e.missingScopes.join(", ")}.`.trim() : e.hint,
    field: e.code === "bad_token" || e.code === "missing_scopes" ? "token" : e.code === "bad_base_url" || e.code === "invalid_input" ? "baseUrl" : undefined,
  });
}

export const verifySchema = z.object({
  kind: z.enum(INTEGRATION_KINDS),
  token: z.string().trim().max(4096).optional(),
  baseUrl: z.string().trim().max(500).nullish(),
  mode: z.enum(["socket", "apikey"]).optional(),
});

export const createIntegrationSchema = verifySchema.extend({
  name: z.string().trim().min(1).max(60).optional(),
});

export const updateIntegrationSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  token: z.string().trim().min(1).max(4096).optional(),
  baseUrl: z.string().trim().max(500).nullish(),
  /** Re-run verification with the stored token. */
  recheck: z.boolean().optional(),
});

export interface IntegrationDeps {
  db?: Db;
  verify?: VerifyDeps;
  userId?: string | null;
}

export async function listIntegrations(db: Db = getDb()): Promise<IntegrationView[]> {
  const rows = await db.select().from(integrations).orderBy(desc(integrations.createdAt));
  return rows.map(toIntegrationView);
}

async function getOr404(db: Db, id: string): Promise<Integration> {
  const rows = await db.select().from(integrations).where(eq(integrations.id, id)).limit(1);
  if (!rows[0]) throw new ServiceError(404, "Integration not found.", { code: "not_found" });
  return rows[0];
}

/** Decrypted token for server-side use by provider adapters. Never return it from an API. */
export async function getIntegrationSecret(id: string, db: Db = getDb()): Promise<{ integration: Integration; token: string | null }> {
  const row = await getOr404(db, id);
  return { integration: row, token: row.secretEnc ? decryptSecret(row.secretEnc) : null };
}

function defaultName(kind: IntegrationKind, account: Record<string, unknown>): string {
  const who = account.login ?? account.name ?? account.tailnet;
  return typeof who === "string" && who ? `${PROVIDER_LABEL[kind]} (${who})` : PROVIDER_LABEL[kind];
}

export async function createIntegration(
  input: z.infer<typeof createIntegrationSchema>,
  deps: IntegrationDeps = {},
): Promise<IntegrationView> {
  const db = deps.db ?? getDb();
  const res = await verifyIntegration(input, deps.verify);
  if (!res.ok) throw verifyErrorToServiceError(res);
  const now = new Date();
  const socketMode = input.kind === "tailscale" && !input.token;
  const row: Integration = {
    id: randomUUID(),
    kind: input.kind,
    name: input.name ?? defaultName(input.kind, res.account as Record<string, unknown>),
    baseUrl: res.baseUrl,
    secretEnc: socketMode || !input.token ? null : encryptSecret(input.token),
    account: res.account as Record<string, unknown>,
    scopes: res.scopes,
    status: "ok",
    lastCheckedAt: now,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(integrations).values(row);
  await writeAudit(
    { userId: deps.userId ?? null, action: "integration.create", target: row.name, details: { id: row.id, kind: row.kind, baseUrl: row.baseUrl } },
    db,
  );
  return toIntegrationView(row);
}

export async function updateIntegration(
  id: string,
  patch: z.infer<typeof updateIntegrationSchema>,
  deps: IntegrationDeps = {},
): Promise<IntegrationView> {
  const db = deps.db ?? getDb();
  const row = await getOr404(db, id);
  const set: Partial<Integration> = { updatedAt: new Date() };
  if (patch.name !== undefined) set.name = patch.name;

  const reverify = patch.token !== undefined || patch.baseUrl !== undefined || patch.recheck;
  if (reverify) {
    const token = patch.token ?? (row.secretEnc ? decryptSecret(row.secretEnc) : undefined);
    const baseUrl = patch.baseUrl !== undefined ? patch.baseUrl : row.baseUrl;
    const res = await verifyIntegration({ kind: row.kind, token, baseUrl }, deps.verify);
    set.lastCheckedAt = new Date();
    if (!res.ok) {
      if (patch.token !== undefined || patch.baseUrl !== undefined) throw verifyErrorToServiceError(res);
      set.status = "error";
      set.lastError = res.error.message;
    } else {
      set.status = "ok";
      set.lastError = null;
      set.account = res.account as Record<string, unknown>;
      set.scopes = res.scopes;
      set.baseUrl = res.baseUrl;
      if (patch.token !== undefined) set.secretEnc = encryptSecret(patch.token);
    }
  }
  await db.update(integrations).set(set).where(eq(integrations.id, id));
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "integration.update",
      target: set.name ?? row.name,
      details: { id, fields: Object.keys(patch).filter((k) => k !== "token"), tokenChanged: patch.token !== undefined },
    },
    db,
  );
  return toIntegrationView({ ...row, ...set });
}

export async function deleteIntegration(id: string, deps: IntegrationDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  const row = await getOr404(db, id);
  await db.delete(integrations).where(eq(integrations.id, id));
  await writeAudit({ userId: deps.userId ?? null, action: "integration.delete", target: row.name, details: { id, kind: row.kind } }, db);
}
