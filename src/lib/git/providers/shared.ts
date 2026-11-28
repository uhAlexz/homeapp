import { createHmac, timingSafeEqual } from "node:crypto";
import { ServiceError } from "@/lib/errors";
import type { GitProviderKind } from "@/lib/adapters/git";

/**
 * Shared plumbing for the git provider adapters: injectable `fetch`, a common
 * JSON request helper, HTTP → ServiceError mapping with the codebase's
 * `{code, message, hint}` shape, and constant-time webhook signature checks.
 */

export interface GitProviderDeps {
  fetch?: typeof fetch;
}

export const PROVIDER_LABEL: Record<GitProviderKind, string> = {
  github: "GitHub",
  gitea: "Gitea",
  gitlab: "GitLab",
  gitbucket: "GitBucket",
};

export const TIMEOUT_MS = 15_000;

/** Every adapter surfaces errors this way; routes map it with handleError(). */
export function providerError(
  status: number,
  kind: GitProviderKind,
  context: string,
): ServiceError {
  const label = PROVIDER_LABEL[kind];
  switch (status) {
    case 401:
      return new ServiceError(401, `${label} rejected the saved token.`, {
        code: "bad_token",
        hint: `Reconnect ${label} in Settings › Integrations, then try again.`,
      });
    case 403:
      return new ServiceError(403, `${label} refused the request (permissions or rate limit).`, {
        code: "forbidden",
        hint: `Check that the token still has repository and webhook permissions in Settings › Integrations, or wait for the rate limit to reset.`,
      });
    case 404:
      return new ServiceError(404, `${label} cannot see ${context}.`, {
        code: "not_found",
        hint: "Check that it still exists and that the token can read it (organisation repos may need extra access).",
      });
    case 409:
      return new ServiceError(409, `${label} reported a conflict for ${context}.`, { code: "conflict" });
    default:
      return new ServiceError(502, `${label} answered with HTTP ${status}.`, {
        code: "provider_error",
        hint: "Try again in a moment. If it keeps failing, check the provider's status.",
      });
  }
}

/** Map network failures (DNS, refused, TLS) to a clear ServiceError. */
export function networkError(err: unknown, kind: GitProviderKind, baseUrl: string): ServiceError {
  const label = PROVIDER_LABEL[kind];
  const cause = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code;
  const timeout = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
  return new ServiceError(504, timeout ? `${label} did not answer within ${TIMEOUT_MS / 1000} seconds.` : `Home could not reach ${label} at ${baseUrl}${cause ? ` (${cause})` : ""}.`, {
    code: "network_unreachable",
    hint: "Check the server's connection and the provider URL in Settings › Integrations, then try again.",
  });
}

export interface ApiJson {
  res: Response;
  json: unknown;
  isJson: boolean;
}

/** GET/POST/DELETE a JSON endpoint with a timeout; never throws on non-2xx. */
export async function apiJson(
  f: typeof fetch,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<ApiJson> {
  const res = await f(url, {
    method: init.method ?? "GET",
    headers: {
      accept: "application/json",
      "user-agent": "Home (self-hosted)",
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  try {
    return { res, json: JSON.parse(text), isJson: true };
  } catch {
    return { res, json: null, isJson: false };
  }
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : typeof v === "number" ? String(v) : undefined;

/** Provider error message from a JSON body, when present. */
export function bodyMessage(json: unknown): string | undefined {
  if (!json || typeof json !== "object") return undefined;
  const j = json as Record<string, unknown>;
  return str(j.message) ?? str(j.error) ?? (Array.isArray(j.errors) ? str(j.errors[0]) : undefined);
}

/** Decode the `content` of a contents/files API response (base64, may hold newlines). */
export function decodeBase64Content(payload: unknown): { content: string; size: number; sha: string | null } {
  const j = (payload ?? {}) as Record<string, unknown>;
  const encoding = str(j.encoding);
  const raw = str(j.content) ?? "";
  if (encoding === "base64" || encoding === undefined) {
    const cleaned = raw.replace(/\s/g, "");
    const buf = Buffer.from(cleaned, "base64");
    return { content: buf.toString("utf8"), size: Number(j.size) || buf.length, sha: str(j.sha) ?? str(j.blob_id) ?? null };
  }
  return { content: raw, size: Number(j.size) || raw.length, sha: str(j.sha) ?? str(j.blob_id) ?? null };
}

// ---------------------------------------------------------------------------
// Webhook signature helpers (constant-time)
// ---------------------------------------------------------------------------

export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

/** Constant-time equality for two same-representation strings. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * GitHub/GitBucket/Gitea/Forgejo style: `sha256=<hex>` (prefix optional on
 * Gitea). Compares digests with timingSafeEqual.
 */
export function verifyHmacSha256(payload: string, signature: string, secret: string): boolean {
  const sig = signature.trim().replace(/^sha256=/i, "");
  if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
  const expected = Buffer.from(hmacSha256Hex(secret, payload), "utf8");
  const actual = Buffer.from(sig.toLowerCase(), "utf8");
  return timingSafeEqual(expected, actual);
}

/** GitLab style: a plain shared token compared in constant time. */
export function verifyPlainToken(provided: string, secret: string): boolean {
  return safeEqual(provided.trim(), secret);
}

// ---------------------------------------------------------------------------
// Small object mappers shared by providers
// ---------------------------------------------------------------------------

export const asStr = (v: unknown): string => str(v) ?? "";
export const asNum = (v: unknown): number => (typeof v === "number" ? v : Number(v) || 0);
export const asBool = (v: unknown): boolean => v === true || v === "true";
export const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
