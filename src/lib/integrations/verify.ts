import http from "node:http";
import type { IntegrationKind } from "@/lib/db/schema";

/**
 * Live credential checks per provider, used before an integration is saved.
 * Pure w.r.t. I/O: `fetch` and the Tailscale socket request are injectable.
 */

export const TAILSCALE_SOCKET = "/var/run/tailscale/tailscaled.sock";
const TIMEOUT_MS = 10_000;

export const REQUIRED_SCOPES: Partial<Record<IntegrationKind, string[]>> = {
  github: ["repo", "admin:repo_hook"],
  gitlab: ["api"],
};

export const TOKEN_PAGES: Record<IntegrationKind, (baseUrl?: string) => string> = {
  github: (b) =>
    `${b && !/github\.com/.test(b) ? b.replace(/\/+$/, "") : "https://github.com"}/settings/tokens/new?scopes=repo,admin:repo_hook,read:user&description=Home`,
  gitlab: (b) => `${(b || "https://gitlab.com").replace(/\/+$/, "")}/-/user_settings/personal_access_tokens?name=Home&scopes=api,read_user`,
  // Self-hosted only: no page until the server URL is known.
  gitea: (b) => (b ? `${b.replace(/\/+$/, "")}/user/settings/applications` : ""),
  gitbucket: (b) => (b ? `${b.replace(/\/+$/, "")}/admin/application` : ""),
  cloudflare: () => "https://dash.cloudflare.com/profile/api-tokens",
  tailscale: () => "https://login.tailscale.com/admin/settings/keys",
};

export const CLOUDFLARE_PERMISSIONS = [
  "Account › Cloudflare Tunnel › Edit",
  "Account › Account Settings › Read",
  "Zone › Zone › Read",
  "Zone › DNS › Edit",
];

export interface VerifyInput {
  kind: IntegrationKind;
  token?: string | null;
  baseUrl?: string | null;
  /** Tailscale: local socket (default when no token) or API key. */
  mode?: "socket" | "apikey";
}

export type VerifyErrorCode =
  | "bad_token"
  | "missing_scopes"
  | "network_unreachable"
  | "bad_base_url"
  | "socket_unavailable"
  | "not_running"
  | "provider_error"
  | "invalid_input";

export interface VerifyError {
  code: VerifyErrorCode;
  message: string;
  hint?: string;
  missingScopes?: string[];
  /** Suggested HTTP status for API responses. */
  status: number;
}

export interface VerifiedAccount {
  login?: string;
  name?: string;
  email?: string;
  id?: string;
  avatarUrl?: string;
  accountId?: string;
  accounts?: { id: string; name: string }[];
  zones?: number;
  tailnet?: string;
  hostname?: string;
  dnsName?: string;
  devices?: number;
}

export type VerifyResult =
  | { ok: true; account: VerifiedAccount; scopes: string[]; warnings: string[]; baseUrl: string | null }
  | { ok: false; error: VerifyError };

export interface SocketResponse {
  status: number;
  body: string;
}

export interface VerifyDeps {
  fetch?: typeof fetch;
  /** GET over a unix socket (Tailscale local API). */
  socketRequest?: (socketPath: string, path: string, headers: Record<string, string>) => Promise<SocketResponse>;
  demo?: boolean;
}

const fail = (code: VerifyErrorCode, message: string, extra: Partial<VerifyError> = {}): VerifyResult => ({
  ok: false,
  error: {
    code,
    message,
    status:
      extra.status ??
      (code === "bad_token" ? 401 : code === "missing_scopes" ? 403 : code === "invalid_input" || code === "bad_base_url" ? 400 : 502),
    ...extra,
  },
});

export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.username || u.password) return null;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

function networkError(err: unknown, customBase: string | null, provider: string): VerifyResult {
  const cause = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code;
  const timeout = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
  if (customBase && (cause === "ENOTFOUND" || cause === "EAI_AGAIN" || cause === "ECONNREFUSED" || cause === "CERT_HAS_EXPIRED" || cause === "DEPTH_ZERO_SELF_SIGNED_CERT" || cause === "UNABLE_TO_VERIFY_LEAF_SIGNATURE")) {
    return fail("bad_base_url", `Could not reach ${customBase}${cause ? ` (${cause})` : ""}.`, {
      hint: `Check the ${provider} URL: it should be the address you open in the browser, e.g. https://git.example.com.`,
    });
  }
  return fail("network_unreachable", timeout ? `${provider} did not answer within 10 seconds.` : `Home could not reach ${provider}${cause ? ` (${cause})` : ""}.`, {
    hint: "Check the server's internet connection and DNS, then try again.",
    status: 504,
  });
}

async function getJson(
  f: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<{ res: Response; json: unknown; isJson: boolean }> {
  const res = await f(url, { headers: { accept: "application/json", "user-agent": "Home (self-hosted)", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  try {
    return { res, json: JSON.parse(text), isJson: true };
  } catch {
    return { res, json: null, isJson: false };
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : undefined);

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

async function verifyGithub(token: string, base: string | null, f: typeof fetch): Promise<VerifyResult> {
  const api = base && !/^https:\/\/(api\.)?github\.com$/i.test(base) ? `${base}/api/v3` : "https://api.github.com";
  let r;
  try {
    r = await getJson(f, `${api}/user`, { authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" });
  } catch (err) {
    return networkError(err, api === "https://api.github.com" ? null : base, "GitHub");
  }
  if (r.res.status === 401) return fail("bad_token", "GitHub rejected this token.", { hint: "Check that you copied the whole token and that it has not expired or been revoked." });
  if (!r.isJson || r.res.status === 404) {
    return fail("bad_base_url", `${base ?? api} does not look like a GitHub server.`, { hint: "For GitHub Enterprise use the server's address, e.g. https://github.example.com." });
  }
  if (r.res.status === 403) return fail("missing_scopes", "GitHub refused the request with this token.", { hint: "Create a classic token with the repo and admin:repo_hook scopes.", missingScopes: REQUIRED_SCOPES.github });
  if (!r.res.ok) return fail("provider_error", `GitHub answered with HTTP ${r.res.status}.`);
  const u = r.json as Record<string, unknown>;
  const header = r.res.headers.get("x-oauth-scopes");
  const scopes = header ? header.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const warnings: string[] = [];
  if (header === null) {
    warnings.push("This looks like a fine-grained token, so its permissions cannot be checked. Give it Contents (read) and Webhooks (read and write) on the repositories you deploy.");
  } else {
    const missing = REQUIRED_SCOPES.github!.filter((s) => !scopes.includes(s));
    if (missing.length > 0) {
      return fail("missing_scopes", `This token is missing the ${missing.join(" and ")} scope${missing.length > 1 ? "s" : ""}.`, {
        missingScopes: missing,
        hint: "Create a new token with the pre-filled scopes (Connect opens the right page) and paste it here.",
      });
    }
  }
  return {
    ok: true,
    account: { login: str(u.login), name: str(u.name), email: str(u.email), id: str(u.id), avatarUrl: str(u.avatar_url) },
    scopes,
    warnings,
    baseUrl: api === "https://api.github.com" ? null : base,
  };
}

async function verifyGitea(token: string, base: string | null, f: typeof fetch, label: "Gitea" | "GitBucket"): Promise<VerifyResult> {
  if (!base) return fail("invalid_input", `Enter your ${label} server URL.`, { hint: "For example https://git.example.com" });
  const url = label === "Gitea" ? `${base}/api/v1/user` : `${base}/api/v3/user`;
  let r;
  try {
    r = await getJson(f, url, { authorization: `token ${token}` });
  } catch (err) {
    return networkError(err, base, label);
  }
  if (r.res.status === 401) return fail("bad_token", `${label} rejected this token.`, { hint: "Check that you copied the whole token and that it has not been deleted." });
  if (r.res.status === 403) {
    const msg = str((r.json as Record<string, unknown> | null)?.message) ?? "";
    const m = /required scope\(s\): \[([^\]]+)\]/i.exec(msg);
    const missing = m ? m[1].split(/[ ,]+/).filter(Boolean) : ["read:user", "write:repository"];
    return fail("missing_scopes", `This token is missing permissions: ${missing.join(", ")}.`, {
      missingScopes: missing,
      hint: `Create a token with ${label === "Gitea" ? "read:user, write:repository and write:issue (webhooks)" : "full access"} and paste it here.`,
    });
  }
  if (!r.isJson || r.res.status === 404) {
    return fail("bad_base_url", `${base} does not look like a ${label} server.`, { hint: `Use the address you open in the browser, without /api.` });
  }
  if (!r.res.ok) return fail("provider_error", `${label} answered with HTTP ${r.res.status}.`);
  const u = r.json as Record<string, unknown>;
  return {
    ok: true,
    account: { login: str(u.login) ?? str(u.username), name: str(u.full_name) ?? str(u.name), email: str(u.email), id: str(u.id), avatarUrl: str(u.avatar_url) },
    scopes: [],
    warnings: [],
    baseUrl: base,
  };
}

async function verifyGitlab(token: string, base: string | null, f: typeof fetch): Promise<VerifyResult> {
  const root = base ?? "https://gitlab.com";
  let r;
  try {
    r = await getJson(f, `${root}/api/v4/user`, { "private-token": token });
  } catch (err) {
    return networkError(err, base, "GitLab");
  }
  if (r.res.status === 401) return fail("bad_token", "GitLab rejected this token.", { hint: "Check that you copied the whole token and that it has not expired." });
  if (r.res.status === 403) {
    return fail("missing_scopes", "This token is missing the api scope.", { missingScopes: ["api"], hint: "Create a token with the api and read_user scopes and paste it here." });
  }
  if (!r.isJson || r.res.status === 404) return fail("bad_base_url", `${root} does not look like a GitLab server.`, { hint: "Use the address you open in the browser, e.g. https://gitlab.example.com." });
  if (!r.res.ok) return fail("provider_error", `GitLab answered with HTTP ${r.res.status}.`);
  const u = r.json as Record<string, unknown>;

  let scopes: string[] = [];
  const warnings: string[] = [];
  try {
    const s = await getJson(f, `${root}/api/v4/personal_access_tokens/self`, { "private-token": token });
    if (s.res.ok && s.isJson && Array.isArray((s.json as Record<string, unknown>).scopes)) {
      scopes = ((s.json as Record<string, unknown>).scopes as unknown[]).filter((x): x is string => typeof x === "string");
    } else {
      warnings.push("Could not read this token's scopes; make sure it has the api scope.");
    }
  } catch {
    warnings.push("Could not read this token's scopes; make sure it has the api scope.");
  }
  if (scopes.length > 0 && !scopes.includes("api")) {
    return fail("missing_scopes", "This token is missing the api scope.", { missingScopes: ["api"], hint: "Create a token with the api and read_user scopes and paste it here." });
  }
  return {
    ok: true,
    account: { login: str(u.username), name: str(u.name), email: str(u.email), id: str(u.id), avatarUrl: str(u.avatar_url) },
    scopes,
    warnings,
    baseUrl: base,
  };
}

async function verifyCloudflare(token: string, f: typeof fetch): Promise<VerifyResult> {
  const api = "https://api.cloudflare.com/client/v4";
  const auth = { authorization: `Bearer ${token}` };
  let r;
  try {
    r = await getJson(f, `${api}/user/tokens/verify`, auth);
  } catch (err) {
    return networkError(err, null, "Cloudflare");
  }
  const body = (r.json ?? {}) as { success?: boolean; result?: { id?: string; status?: string }; errors?: { message?: string }[] };
  if (r.res.status === 401 || r.res.status === 400 || body.success === false) {
    return fail("bad_token", "Cloudflare rejected this API token.", { hint: "Create an API token (not the Global API Key) and paste it here." });
  }
  if (!r.res.ok) return fail("provider_error", `Cloudflare answered with HTTP ${r.res.status}.`);
  if (body.result?.status && body.result.status !== "active") {
    return fail("bad_token", `This API token is ${body.result.status}.`, { hint: "Activate it in the Cloudflare dashboard or create a new one." });
  }

  const missing: string[] = [];
  let accounts: { id: string; name: string }[] = [];
  let zones = 0;
  try {
    const a = await getJson(f, `${api}/accounts?per_page=50`, auth);
    const res = (a.json ?? {}) as { success?: boolean; result?: { id: string; name: string }[] };
    if (a.res.ok && res.success !== false && Array.isArray(res.result)) accounts = res.result.map((x) => ({ id: x.id, name: x.name }));
    if (accounts.length === 0) missing.push(CLOUDFLARE_PERMISSIONS[0], CLOUDFLARE_PERMISSIONS[1]);
    const z = await getJson(f, `${api}/zones?per_page=50`, auth);
    const zres = (z.json ?? {}) as { success?: boolean; result?: unknown[]; result_info?: { total_count?: number } };
    if (z.res.ok && zres.success !== false) zones = zres.result_info?.total_count ?? zres.result?.length ?? 0;
    else missing.push(CLOUDFLARE_PERMISSIONS[2], CLOUDFLARE_PERMISSIONS[3]);
  } catch (err) {
    return networkError(err, null, "Cloudflare");
  }
  if (missing.length > 0) {
    return fail("missing_scopes", "This token works but is missing permissions Home needs.", {
      missingScopes: missing,
      hint: `Edit the token in Cloudflare and add: ${missing.join(", ")}.`,
    });
  }
  const warnings = zones === 0 ? ["No zones are visible to this token. Add Zone › Zone › Read and Zone › DNS › Edit for the domains you want to use."] : [];
  return {
    ok: true,
    account: { id: body.result?.id, accountId: accounts[0]?.id, name: accounts[0]?.name, accounts, zones },
    scopes: [],
    warnings,
    baseUrl: null,
  };
}

export function defaultSocketRequest(socketPath: string, reqPath: string, headers: Record<string, string>): Promise<SocketResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: reqPath, method: "GET", headers, timeout: TIMEOUT_MS }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    req.on("error", reject);
    req.end();
  });
}

async function verifyTailscaleSocket(deps: VerifyDeps): Promise<VerifyResult> {
  const request = deps.socketRequest ?? defaultSocketRequest;
  let res: SocketResponse;
  try {
    res = await request(TAILSCALE_SOCKET, "/localapi/v0/status", { Host: "local-tailscaled.sock" });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    return fail("socket_unavailable", `Tailscale's local socket is not available${code ? ` (${code})` : ""}.`, {
      hint: "Install Tailscale on the host and mount /var/run/tailscale into the Home container (see compose.yaml), or use an API key instead.",
      status: 424,
    });
  }
  if (res.status === 403) {
    return fail("socket_unavailable", "Tailscale refused access to its local API.", {
      hint: "Run Home as root, or run `tailscale set --operator=<user>` on the host for Home's user.",
      status: 424,
    });
  }
  let s: Record<string, unknown>;
  try {
    s = JSON.parse(res.body) as Record<string, unknown>;
  } catch {
    return fail("provider_error", "Tailscale's local API returned an unexpected response.");
  }
  const state = str(s.BackendState);
  if (state !== "Running") {
    return fail("not_running", `Tailscale is ${state ? state.toLowerCase() : "not running"} on this machine.`, {
      hint: state === "NeedsLogin" ? "Run `tailscale up` on the host and sign in." : "Start Tailscale on the host (`tailscale up`).",
      status: 424,
    });
  }
  const self = (s.Self ?? {}) as Record<string, unknown>;
  const tailnet = (s.CurrentTailnet ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    account: {
      tailnet: str(tailnet.Name) ?? str(tailnet.MagicDNSSuffix),
      hostname: str(self.HostName),
      dnsName: str(self.DNSName)?.replace(/\.$/, ""),
      devices: s.Peer && typeof s.Peer === "object" ? Object.keys(s.Peer as object).length + 1 : 1,
    },
    scopes: [],
    warnings: [],
    baseUrl: null,
  };
}

async function verifyTailscaleKey(token: string, f: typeof fetch): Promise<VerifyResult> {
  let r;
  try {
    r = await getJson(f, "https://api.tailscale.com/api/v2/tailnet/-/devices", { authorization: `Bearer ${token}` });
  } catch (err) {
    return networkError(err, null, "Tailscale");
  }
  if (r.res.status === 401) return fail("bad_token", "Tailscale rejected this API key.", { hint: "Generate a new API access token in the admin console and paste it here." });
  if (r.res.status === 403) return fail("missing_scopes", "This key cannot list devices.", { missingScopes: ["devices:core:read"], hint: "Use an API access token or an OAuth client with devices:core:read." });
  if (!r.res.ok || !r.isJson) return fail("provider_error", `Tailscale answered with HTTP ${r.res.status}.`);
  const devices = Array.isArray((r.json as Record<string, unknown>).devices) ? ((r.json as Record<string, unknown>).devices as unknown[]).length : 0;
  return { ok: true, account: { tailnet: "-", devices }, scopes: [], warnings: [], baseUrl: null };
}

function demoAccount(kind: IntegrationKind): VerifiedAccount {
  switch (kind) {
    case "cloudflare":
      return { id: "demo-token", accountId: "0123456789abcdef", name: "Demo account", accounts: [{ id: "0123456789abcdef", name: "Demo account" }], zones: 2 };
    case "tailscale":
      return { tailnet: "demo.ts.net", hostname: "home", dnsName: "home.demo.ts.net", devices: 4 };
    default:
      return { login: "demo", name: "Demo User", email: "demo@example.com", id: "1" };
  }
}

export async function verifyIntegration(input: VerifyInput, deps: VerifyDeps = {}): Promise<VerifyResult> {
  const f = deps.fetch ?? fetch;
  const token = input.token?.trim() ?? "";
  const rawBase = input.baseUrl?.trim() ?? "";
  const base = normalizeBaseUrl(rawBase);
  if (rawBase && !base) return fail("invalid_input", "That URL is not valid.", { hint: "Use the full address, e.g. https://git.example.com" });

  const socketMode = input.kind === "tailscale" && (input.mode === "socket" || (!input.mode && !token));
  if (!socketMode && !token) return fail("invalid_input", "Paste a token to verify.");

  const demo = deps.demo ?? process.env.HOME_DEMO_MODE === "true";
  if (demo && (token.startsWith("demo_") || (socketMode && input.kind === "tailscale"))) {
    return {
      ok: true,
      account: demoAccount(input.kind),
      scopes: input.kind === "github" ? ["repo", "admin:repo_hook", "read:user"] : input.kind === "gitlab" ? ["api", "read_user"] : [],
      warnings: [],
      baseUrl: base,
    };
  }

  switch (input.kind) {
    case "github":
      return verifyGithub(token, base, f);
    case "gitea":
      return verifyGitea(token, base, f, "Gitea");
    case "gitbucket":
      return verifyGitea(token, base, f, "GitBucket");
    case "gitlab":
      return verifyGitlab(token, base, f);
    case "cloudflare":
      return verifyCloudflare(token, f);
    case "tailscale":
      return socketMode ? verifyTailscaleSocket(deps) : verifyTailscaleKey(token, f);
  }
}
