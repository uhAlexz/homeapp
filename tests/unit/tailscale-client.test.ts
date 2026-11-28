import { describe, expect, it } from "vitest";
import type { Integration } from "@/lib/db/schema";
import {
  createDemoTailscale,
  createTailscaleClient,
  findServeEntry,
  isSocketIntegration,
  listServeEntries,
  normalizeServePath,
  removeServeEntry,
  serveKey,
  tailscaleClientFor,
  upsertServeEntry,
  type SocketHttpResponse,
  type TailscaleServeConfig,
} from "@/lib/tailscale";

/**
 * Unit tests for the Tailscale local-API client and the pure serve-config
 * merge helpers (src/lib/tailscale/{client,index,demo}.ts). The socket HTTP
 * layer is injected, so requests are asserted directly.
 */

const ok = (body: unknown, headers: Record<string, string> = {}): SocketHttpResponse => ({
  status: 200,
  headers,
  body: typeof body === "string" ? body : JSON.stringify(body),
});

const integ = (secretEnc: string | null): Integration => ({
  id: "i",
  kind: "tailscale",
  name: "TS",
  baseUrl: null,
  secretEnc,
  account: null,
  scopes: null,
  status: "ok",
  lastCheckedAt: null,
  lastError: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe("serve-config helpers", () => {
  it("serveKey and normalizeServePath canonicalize targets", () => {
    expect(serveKey("home.ts.net")).toBe("home.ts.net:443");
    expect(serveKey("h", 8443)).toBe("h:8443");
    expect(normalizeServePath("")).toBe("/");
    expect(normalizeServePath("/")).toBe("/");
    expect(normalizeServePath("app")).toBe("/app");
    expect(normalizeServePath("/app/")).toBe("/app");
    expect(normalizeServePath("app/")).toBe("/app");
  });

  it("upsertServeEntry writes TCP/Web/AllowFunnel without mutating the input", () => {
    const cfg: TailscaleServeConfig = {};
    const snapshot = JSON.stringify(cfg);

    const withApp = upsertServeEntry(cfg, {
      key: "home.ts.net:443",
      path: "/app",
      proxy: "http://127.0.0.1:8080",
    });
    expect(JSON.stringify(cfg)).toBe(snapshot);
    expect(withApp.TCP).toEqual({ "443": { HTTPS: true } });
    expect(withApp.Web).toEqual({
      "home.ts.net:443": { Handlers: { "/app": { Proxy: "http://127.0.0.1:8080" } } },
    });
    expect(withApp.AllowFunnel).toBeUndefined();
    expect(findServeEntry(withApp, "home.ts.net:443", "/app")).toMatchObject({
      key: "home.ts.net:443",
      host: "home.ts.net",
      port: 443,
      path: "/app",
      proxy: "http://127.0.0.1:8080",
      funnel: false,
    });

    const funnel = upsertServeEntry(withApp, {
      key: "home.ts.net:443",
      path: "/pub",
      proxy: "http://127.0.0.1:9090",
      funnel: true,
    });
    expect(funnel.AllowFunnel).toEqual({ "home.ts.net:443": true });
    expect(findServeEntry(funnel, "home.ts.net:443", "/pub")).toMatchObject({ funnel: true });

    // Turning funnel back off removes the flag — and the map once empty.
    const off = upsertServeEntry(funnel, {
      key: "home.ts.net:443",
      path: "/pub",
      proxy: "http://127.0.0.1:9090",
      funnel: false,
    });
    expect(off.AllowFunnel).toBeUndefined();
    expect(findServeEntry(off, "home.ts.net:443", "/app")).not.toBeNull();
  });

  it("removeServeEntry removes handlers and cleans up empty maps", () => {
    let cfg: TailscaleServeConfig = {};
    cfg = upsertServeEntry(cfg, { key: "h.ts.net:443", path: "/", proxy: "http://127.0.0.1:1", funnel: true });
    cfg = upsertServeEntry(cfg, { key: "h.ts.net:443", path: "/b", proxy: "http://127.0.0.1:2" });

    const miss = removeServeEntry(cfg, { key: "h.ts.net:443", path: "/nope" });
    expect(miss.removed).toBe(false);

    const one = removeServeEntry(cfg, { key: "h.ts.net:443", path: "/" });
    expect(one.removed).toBe(true);
    // Handlers remain → the Web entry and the funnel flag are kept.
    expect(one.config.AllowFunnel).toEqual({ "h.ts.net:443": true });
    expect(findServeEntry(one.config, "h.ts.net:443", "/b")).not.toBeNull();

    const last = removeServeEntry(one.config, { key: "h.ts.net:443", path: "/b" });
    expect(last.removed).toBe(true);
    expect(last.config.Web).toEqual({});
    expect(last.config.AllowFunnel).toBeUndefined();
  });

  it("listServeEntries returns entries in key+path order", () => {
    let cfg: TailscaleServeConfig = {};
    cfg = upsertServeEntry(cfg, { key: "b.ts.net:443", path: "/", proxy: "http://x" });
    cfg = upsertServeEntry(cfg, { key: "a.ts.net:443", path: "/z", proxy: "http://y" });
    cfg = upsertServeEntry(cfg, { key: "a.ts.net:443", path: "/a", proxy: "http://w" });
    expect(listServeEntries(cfg).map((e) => `${e.key}${e.path}`)).toEqual([
      "a.ts.net:443/a",
      "a.ts.net:443/z",
      "b.ts.net:443/",
    ]);
  });
});

describe("socket client (injected request)", () => {
  it("reads status: running backend, DNS name without the trailing dot, tailnet name", async () => {
    const seen: { method: string; path: string }[] = [];
    const client = createTailscaleClient({
      request: async (_socket, req) => {
        seen.push({ method: req.method, path: req.path });
        return ok({
          BackendState: "Running",
          Self: { HostName: "nas", DNSName: "nas.tail1234.ts.net." },
          CurrentTailnet: { Name: "alex@github" },
        });
      },
    });
    expect(await client.status()).toMatchObject({
      backendState: "Running",
      dnsName: "nas.tail1234.ts.net",
      hostname: "nas",
      tailnet: "alex@github",
    });
    expect(seen).toEqual([{ method: "GET", path: "/localapi/v0/status" }]);
  });

  it("maps backend and socket failures to typed errors", async () => {
    const stopped = createTailscaleClient({ request: async () => ok({ BackendState: "NeedsLogin" }) });
    await expect(stopped.status()).rejects.toMatchObject({ name: "TailscaleError", code: "not_running" });

    const denied = createTailscaleClient({ request: async () => ({ status: 403, headers: {}, body: "" }) });
    await expect(denied.status()).rejects.toMatchObject({ code: "socket_permission" });

    const missing = createTailscaleClient({
      request: async () => {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    });
    await expect(missing.status()).rejects.toMatchObject({ code: "socket_unavailable" });
  });

  it("round-trips the serve config with ETag conditional PUTs", async () => {
    const sent: { method?: string; path?: string; ifMatch?: string; body?: unknown } = {};
    const client = createTailscaleClient({
      request: async (_socket, req) => {
        if (req.method === "GET") return ok({ Web: {} }, { etag: 'W/"7"' });
        sent.method = req.method;
        sent.path = req.path;
        sent.ifMatch = req.headers?.["If-Match"];
        sent.body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
        return { status: 200, headers: {}, body: "" };
      },
    });

    const { etag, config } = await client.getServeConfig();
    expect(etag).toBe('W/"7"');
    expect(config).toEqual({ Web: {} });

    const next = upsertServeEntry(config, { key: "h.ts.net:443", path: "/", proxy: "http://127.0.0.1:1" });
    await client.putServeConfig(next, { etag });
    expect(sent.method).toBe("PUT");
    expect(sent.path).toBe("/localapi/v0/serve-config");
    expect(sent.ifMatch).toBe('W/"7"');
    expect(sent.body).toMatchObject({ TCP: { "443": { HTTPS: true } } });

    const conflict = createTailscaleClient({ request: async () => ({ status: 412, headers: {}, body: "" }) });
    await expect(conflict.putServeConfig({})).rejects.toMatchObject({ code: "etag_conflict", status: 409 });
  });
});

describe("integration selection + demo client", () => {
  it("only builds a client for socket-mode integrations", () => {
    expect(isSocketIntegration(integ("v1:abc"))).toBe(false);
    expect(isSocketIntegration(integ(null))).toBe(true);
    expect(tailscaleClientFor(integ("v1:abc"), { demo: true })).toBeNull();
    expect(tailscaleClientFor(integ(null), { demo: true })).not.toBeNull();
  });

  it("demo client: status shape + serve config persisted across calls", async () => {
    const demo = createDemoTailscale({ dnsName: "box.ts.net" });
    expect((await demo.status()).dnsName).toBe("box.ts.net");

    const first = await demo.getServeConfig();
    expect(first.etag).toBe('W/"demo-0"');

    const next = upsertServeEntry(first.config, {
      key: serveKey("box.ts.net"),
      path: "/",
      proxy: "http://127.0.0.1:3",
    });
    await demo.putServeConfig(next);

    const second = await demo.getServeConfig();
    expect(second.etag).toBe('W/"demo-1"');
    expect(findServeEntry(second.config, "box.ts.net:443", "/")).not.toBeNull();
  });
});
