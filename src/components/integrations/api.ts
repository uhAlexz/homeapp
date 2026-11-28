"use client";

import { apiFetch, redirectToLogin } from "@/lib/api-client";
import type { IntegrationKind, IntegrationView, VerifiedAccount } from "./providers";

/**
 * Client calls for the integrations API. Verification failures come back as 401/403 with a
 * `code` (bad_token, missing_scopes…), so these calls opt out of apiFetch's automatic 401 →
 * /login redirect and only redirect when the session itself is gone (a 401 without a code).
 */

export interface CredentialInput {
  kind: IntegrationKind;
  token?: string;
  baseUrl?: string | null;
  mode?: "socket" | "apikey";
}

export interface ApiFailure {
  ok: false;
  /** What happened. */
  error: string;
  code?: string;
  /** Why / what to do next. */
  hint?: string;
  field?: string;
  missingScopes?: string[];
  tokenPage?: string;
  status: number;
}

export type VerifyResponse =
  | {
      ok: true;
      account: VerifiedAccount;
      scopes: string[];
      warnings: string[];
      baseUrl: string | null;
      tokenPage: string;
    }
  | ApiFailure;

function failure(res: { error: string; status: number; code?: string; hint?: string; field?: string; data?: unknown }): ApiFailure {
  const data = (res.data ?? {}) as Record<string, unknown>;
  const missing = Array.isArray(data.missingScopes) ? data.missingScopes.filter((s): s is string => typeof s === "string") : undefined;
  let hint = res.hint;
  // The create/update routes fold missing scopes into the hint ("… Missing: repo."); keep it readable.
  if (hint && missing?.length) hint = hint.replace(/\s*Missing: [^.]*\.\s*$/, "").trim() || undefined;
  if (!missing && hint) {
    const m = /Missing: ([^.]+)\.\s*$/.exec(hint);
    if (m) {
      return {
        ok: false,
        error: res.error,
        code: res.code,
        hint: hint.slice(0, m.index).trim() || undefined,
        field: res.field,
        missingScopes: m[1].split(/,\s*/).filter(Boolean),
        tokenPage: typeof data.tokenPage === "string" ? data.tokenPage : undefined,
        status: res.status,
      };
    }
  }
  return {
    ok: false,
    error: res.error,
    code: res.code,
    hint,
    field: res.field,
    missingScopes: missing,
    tokenPage: typeof data.tokenPage === "string" ? data.tokenPage : undefined,
    status: res.status,
  };
}

/** A 401 without a verification code means the session expired. */
function sessionGone(res: { ok: false; status: number; code?: string }): boolean {
  if (res.status === 401 && !res.code) {
    redirectToLogin("expired");
    return true;
  }
  return false;
}

function body(input: CredentialInput): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: input.kind };
  if (input.token) out.token = input.token;
  if (input.baseUrl) out.baseUrl = input.baseUrl;
  if (input.mode) out.mode = input.mode;
  return out;
}

export async function verifyCredential(input: CredentialInput, signal?: AbortSignal): Promise<VerifyResponse> {
  const res = await apiFetch<Extract<VerifyResponse, { ok: true }>>("/api/integrations/verify", {
    method: "POST",
    json: body(input),
    redirectOn401: false,
    signal,
  });
  if (res.ok) return { ...res.data, ok: true };
  sessionGone(res);
  return failure(res);
}

export async function createIntegration(
  input: CredentialInput & { name?: string },
): Promise<{ ok: true; integration: IntegrationView } | ApiFailure> {
  const json = body(input);
  if (input.name) json.name = input.name;
  const res = await apiFetch<{ integration: IntegrationView }>("/api/integrations", {
    method: "POST",
    json,
    redirectOn401: false,
  });
  if (res.ok) return { ok: true, integration: res.data.integration };
  sessionGone(res);
  return failure(res);
}

export async function updateIntegration(
  id: string,
  patch: { name?: string; token?: string; baseUrl?: string | null; recheck?: boolean },
): Promise<{ ok: true; integration: IntegrationView } | ApiFailure> {
  const res = await apiFetch<{ integration: IntegrationView }>(`/api/integrations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    json: patch,
    redirectOn401: false,
  });
  if (res.ok) return { ok: true, integration: res.data.integration };
  sessionGone(res);
  return failure(res);
}

export async function deleteIntegration(id: string): Promise<{ ok: true } | ApiFailure> {
  const res = await apiFetch<{ ok: true }>(`/api/integrations/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (res.ok) return { ok: true };
  return failure(res);
}

export async function listIntegrations(): Promise<{ ok: true; integrations: IntegrationView[] } | ApiFailure> {
  const res = await apiFetch<{ integrations: IntegrationView[] }>("/api/integrations");
  if (res.ok && Array.isArray(res.data?.integrations)) return { ok: true, integrations: res.data.integrations };
  if (res.ok) return { ok: false, error: "Home returned an unexpected response.", status: res.status };
  return failure(res);
}
