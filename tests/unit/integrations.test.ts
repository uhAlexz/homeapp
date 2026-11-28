import { mkdtempSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/client";
import { auditLog, integrations } from "@/lib/db/schema";
import { createIntegration, deleteIntegration, listIntegrations, updateIntegration } from "@/lib/integrations/service";
import { TOKEN_PAGES, verifyIntegration, type VerifyDeps } from "@/lib/integrations/verify";

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
const fetchOf = (h: Handler) => vi.fn(async (url: string | URL | Request, init?: RequestInit) => h(String(url), init ?? {})) as unknown as typeof fetch;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

const saved = { key: process.env.HOME_SECRET_KEY, dir: process.env.HOME_DATA_DIR };
beforeAll(() => {
  process.env.HOME_SECRET_KEY = randomBytes(32).toString("base64");
  process.env.HOME_DATA_DIR = mkdtempSync(path.join(tmpdir(), "home-int-"));
});
afterAll(() => {
  if (saved.key === undefined) delete process.env.HOME_SECRET_KEY;
  else process.env.HOME_SECRET_KEY = saved.key;
  process.env.HOME_DATA_DIR = saved.dir;
});

describe("verifyIntegration: GitHub", () => {
  it("returns the account and scopes", async () => {
    const f = fetchOf((url, init) => {
      expect(url).toBe("https://api.github.com/user");
      expect(header(init, "authorization")).toBe("Bearer ghp_good");
      return json({ login: "octo", id: 1, name: "Octo Cat", avatar_url: "https://a/x.png" }, 200, { "x-oauth-scopes": "repo, admin:repo_hook, read:user" });
    });
    const res = await verifyIntegration({ kind: "github", token: "ghp_good" }, { fetch: f, demo: false });
    expect(res).toEqual({
      ok: true,
      account: { login: "octo", name: "Octo Cat", email: undefined, id: "1", avatarUrl: "https://a/x.png" },
      scopes: ["repo", "admin:repo_hook", "read:user"],
      warnings: [],
      baseUrl: null,
    });
  });

  it("401 → bad token, missing scopes listed, GHES base URL, fine-grained warning", async () => {
    const bad = await verifyIntegration({ kind: "github", token: "x" }, { fetch: fetchOf(() => json({ message: "Bad credentials" }, 401)), demo: false });
    expect(bad).toMatchObject({ ok: false, error: { code: "bad_token", status: 401 } });

    const scopes = await verifyIntegration(
      { kind: "github", token: "x" },
      { fetch: fetchOf(() => json({ login: "o" }, 200, { "x-oauth-scopes": "repo" })), demo: false },
    );
    expect(scopes).toMatchObject({ ok: false, error: { code: "missing_scopes", status: 403, missingScopes: ["admin:repo_hook"] } });

    const ghes = vi.fn(async (url: string) => {
      expect(url).toBe("https://ghe.example.com/api/v3/user");
      return json({ login: "e" }, 200);
    });
    const r = await verifyIntegration({ kind: "github", token: "x", baseUrl: "ghe.example.com/" }, { fetch: ghes as unknown as typeof fetch, demo: false });
    expect(r).toMatchObject({ ok: true, baseUrl: "https://ghe.example.com", warnings: [expect.stringMatching(/fine-grained/)] });

    const html = await verifyIntegration(
      { kind: "github", token: "x", baseUrl: "https://intranet.example.com" },
      { fetch: fetchOf(() => new Response("<html>login</html>", { status: 200 })), demo: false },
    );
    expect(html).toMatchObject({ ok: false, error: { code: "bad_base_url", status: 400 } });
  });

  it("network failures are reported precisely", async () => {
    const down = fetchOf(() => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    });
    expect(await verifyIntegration({ kind: "github", token: "x" }, { fetch: down, demo: false })).toMatchObject({
      ok: false,
      error: { code: "network_unreachable", status: 504 },
    });
    expect(await verifyIntegration({ kind: "gitea", token: "x", baseUrl: "https://gitea.nope" }, { fetch: down, demo: false })).toMatchObject({
      ok: false,
      error: { code: "bad_base_url", message: expect.stringContaining("ENOTFOUND") },
    });
  });
});

describe("verifyIntegration: other providers", () => {
  it("Gitea needs a base URL and parses scope errors", async () => {
    expect(await verifyIntegration({ kind: "gitea", token: "x" }, { demo: false })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    const ok = await verifyIntegration(
      { kind: "gitea", token: "x", baseUrl: "https://git.example.com" },
      { fetch: fetchOf((url, init) => (expect(header(init, "authorization")).toBe("token x"), expect(url).toBe("https://git.example.com/api/v1/user"), json({ login: "g", full_name: "G" }))), demo: false },
    );
    expect(ok).toMatchObject({ ok: true, account: { login: "g", name: "G" } });
    const scoped = await verifyIntegration(
      { kind: "gitea", token: "x", baseUrl: "https://git.example.com" },
      { fetch: fetchOf(() => json({ message: "token does not have at least one of required scope(s): [read:user]" }, 403)), demo: false },
    );
    expect(scoped).toMatchObject({ ok: false, error: { code: "missing_scopes", missingScopes: ["read:user"] } });
  });

  it("GitLab reads token scopes", async () => {
    const f = fetchOf((url) =>
      url.endsWith("/api/v4/user") ? json({ username: "gl", id: 9 }) : json({ scopes: ["read_user"] }),
    );
    const res = await verifyIntegration({ kind: "gitlab", token: "glpat" }, { fetch: f, demo: false });
    expect(res).toMatchObject({ ok: false, error: { code: "missing_scopes", missingScopes: ["api"] } });
    const good = await verifyIntegration(
      { kind: "gitlab", token: "glpat", baseUrl: "https://gitlab.example.com" },
      { fetch: fetchOf((url) => (url.endsWith("/user") ? json({ username: "gl" }) : json({ scopes: ["api", "read_user"] }))), demo: false },
    );
    expect(good).toMatchObject({ ok: true, scopes: ["api", "read_user"], baseUrl: "https://gitlab.example.com" });
  });

  it("Cloudflare verifies the token, lists accounts and counts zones", async () => {
    const f = fetchOf((url) => {
      if (url.endsWith("/user/tokens/verify")) return json({ success: true, result: { id: "tok", status: "active" } });
      if (url.includes("/accounts")) return json({ success: true, result: [{ id: "acc1", name: "Home Lab" }] });
      return json({ success: true, result: [{}, {}], result_info: { total_count: 2 } });
    });
    expect(await verifyIntegration({ kind: "cloudflare", token: "cf" }, { fetch: f, demo: false })).toMatchObject({
      ok: true,
      account: { accountId: "acc1", name: "Home Lab", zones: 2 },
    });
    const invalid = fetchOf(() => json({ success: false, errors: [{ code: 1000, message: "Invalid API Token" }] }, 401));
    expect(await verifyIntegration({ kind: "cloudflare", token: "cf" }, { fetch: invalid, demo: false })).toMatchObject({ ok: false, error: { code: "bad_token" } });
    const noAccounts = fetchOf((url) =>
      url.endsWith("/verify") ? json({ success: true, result: { status: "active" } }) : url.includes("/accounts") ? json({ success: true, result: [] }) : json({ success: false }, 403),
    );
    const res = await verifyIntegration({ kind: "cloudflare", token: "cf" }, { fetch: noAccounts, demo: false });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.missingScopes).toHaveLength(4);
  });

  it("Tailscale: local socket status and API key mode", async () => {
    const socketRequest: VerifyDeps["socketRequest"] = async (socketPath, p, headers) => {
      expect(socketPath).toBe("/var/run/tailscale/tailscaled.sock");
      expect(p).toBe("/localapi/v0/status");
      expect(headers.Host).toBe("local-tailscaled.sock");
      return {
        status: 200,
        body: JSON.stringify({ BackendState: "Running", Self: { HostName: "nas", DNSName: "nas.tail1234.ts.net." }, CurrentTailnet: { Name: "alex@github" }, Peer: { a: {}, b: {} } }),
      };
    };
    expect(await verifyIntegration({ kind: "tailscale" }, { socketRequest, demo: false })).toMatchObject({
      ok: true,
      account: { tailnet: "alex@github", hostname: "nas", dnsName: "nas.tail1234.ts.net", devices: 3 },
    });
    const missing: VerifyDeps["socketRequest"] = async () => {
      throw Object.assign(new Error("connect ENOENT"), { code: "ENOENT" });
    };
    expect(await verifyIntegration({ kind: "tailscale", mode: "socket" }, { socketRequest: missing, demo: false })).toMatchObject({
      ok: false,
      error: { code: "socket_unavailable", hint: expect.stringContaining("/var/run/tailscale") },
    });
    const stopped: VerifyDeps["socketRequest"] = async () => ({ status: 200, body: JSON.stringify({ BackendState: "NeedsLogin" }) });
    expect(await verifyIntegration({ kind: "tailscale" }, { socketRequest: stopped, demo: false })).toMatchObject({ ok: false, error: { code: "not_running" } });

    const key = fetchOf((url) => (expect(url).toBe("https://api.tailscale.com/api/v2/tailnet/-/devices"), json({ devices: [{}, {}] })));
    expect(await verifyIntegration({ kind: "tailscale", token: "tskey-api-x" }, { fetch: key, demo: false })).toMatchObject({ ok: true, account: { devices: 2 } });
  });

  it("demo mode accepts demo_ tokens without network", async () => {
    const f = vi.fn();
    const res = await verifyIntegration({ kind: "github", token: "demo_abc" }, { fetch: f as unknown as typeof fetch, demo: true });
    expect(res).toMatchObject({ ok: true, account: { login: "demo" } });
    expect(f).not.toHaveBeenCalled();
  });

  it("builds pre-filled token pages", () => {
    expect(TOKEN_PAGES.github()).toBe("https://github.com/settings/tokens/new?scopes=repo,admin:repo_hook,read:user&description=Home");
    expect(TOKEN_PAGES.gitlab("https://gl.example.com/")).toBe("https://gl.example.com/-/user_settings/personal_access_tokens?name=Home&scopes=api,read_user");
  });
});

describe("integrations service", () => {
  it("stores tokens encrypted, returns only hints and never audits secrets", async () => {
    const db = createTestDb();
    const verify: VerifyDeps = {
      demo: false,
      fetch: fetchOf((_url, init) =>
        header(init, "authorization") === "Bearer ghp_secret_token_1234"
          ? json({ login: "octo" }, 200, { "x-oauth-scopes": "repo, admin:repo_hook" })
          : json({}, 401),
      ),
    };
    const view = await createIntegration({ kind: "github", token: "ghp_secret_token_1234" }, { db, verify });
    expect(view).toMatchObject({ name: "GitHub (octo)", hint: "…1234", hasSecret: true, status: "ok", scopes: ["repo", "admin:repo_hook"] });
    expect(JSON.stringify(view)).not.toContain("ghp_secret");
    const [row] = await db.select().from(integrations);
    expect(row.secretEnc).toMatch(/^v1:/);
    expect(row.secretEnc).not.toContain("ghp_secret");

    await expect(createIntegration({ kind: "github", token: "wrong" }, { db, verify })).rejects.toMatchObject({ status: 401, code: "bad_token", field: "token" });
    await expect(updateIntegration(view.id, { token: "wrong" }, { db, verify })).rejects.toMatchObject({ status: 401 });
    const renamed = await updateIntegration(view.id, { name: "Work GitHub", recheck: true }, { db, verify });
    expect(renamed).toMatchObject({ name: "Work GitHub", status: "ok" });
    expect((await listIntegrations(db)).map((i) => i.hint)).toEqual(["…1234"]);

    await deleteIntegration(view.id, { db });
    expect(await listIntegrations(db)).toEqual([]);
    const audit = JSON.stringify(await db.select().from(auditLog));
    expect(audit).toContain("integration.create");
    expect(audit).not.toContain("ghp_secret");
  });
});
