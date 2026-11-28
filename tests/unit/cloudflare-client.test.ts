import { describe, expect, it, vi } from "vitest";
import { createCloudflareClient, tunnelDnsTarget } from "@/lib/cloudflare/client";

/**
 * Unit tests for the Cloudflare v4 API client (src/lib/cloudflare/client.ts).
 * `fetch` is injected, so every test asserts the exact request(s) made:
 * method, URL and parsed JSON body.
 */

type Call = { method: string; url: string; body?: unknown };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: String(url),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { f, calls };
}

const client = (f: typeof fetch) => createCloudflareClient("tok_test", { fetch: f, apiBase: "https://cf.test" });

describe("zones", () => {
  it("findZone picks the longest suffix match", async () => {
    const zones = [
      { id: "z-demo", name: "demo.example" },
      { id: "z-internal", name: "internal.example" },
      { id: "z-sub", name: "sub.demo.example" },
    ];
    const { f, calls } = fakeFetch((call) => {
      expect(call.method).toBe("GET");
      expect(call.url).toContain("/zones");
      return json({ success: true, result: zones });
    });
    const c = client(f);
    expect((await c.findZone("app.demo.example"))?.id).toBe("z-demo");
    expect((await c.findZone("deep.sub.demo.example"))?.id).toBe("z-sub");
    expect((await c.findZone("x.internal.example"))?.id).toBe("z-internal");
    expect(await c.findZone("other.tld")).toBeNull();
    expect(await c.findZone("notdemo.example")).toBeNull();
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe("ensureTunnel", () => {
  it("reuses the stored tunnel id without listing or creating", async () => {
    const { f, calls } = fakeFetch((call) => {
      if (call.url === "https://cf.test/accounts/acc/cfd_tunnel/t-1?is_deleted=false") {
        return json({ success: true, result: { id: "t-1", name: "home" } });
      }
      throw new Error(`unexpected call ${call.method} ${call.url}`);
    });
    expect(await client(f).ensureTunnel("acc", "home", { existingId: "t-1" })).toEqual({
      id: "t-1",
      name: "home",
      created: false,
    });
    expect(calls).toHaveLength(1);
  });

  it("falls back to a name lookup when the stored id was deleted", async () => {
    const { f, calls } = fakeFetch((call) => {
      if (call.url.includes("/cfd_tunnel/t-gone")) {
        return json({ success: false, errors: [{ code: 2000, message: "not found" }] }, 404);
      }
      if (call.url.includes("/cfd_tunnel?name=")) {
        return json({ success: true, result: [{ id: "t-2", name: "home" }] });
      }
      throw new Error(`unexpected call ${call.method} ${call.url}`);
    });
    expect(await client(f).ensureTunnel("acc", "home", { existingId: "t-gone" })).toEqual({
      id: "t-2",
      name: "home",
      created: false,
    });
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  it("creates the tunnel only when no name match exists", async () => {
    const { f, calls } = fakeFetch((call) => {
      if (call.method === "POST") return json({ success: true, result: { id: "t-3", name: "home" } });
      if (call.url.includes("/cfd_tunnel?name=")) return json({ success: true, result: [] });
      throw new Error(`unexpected call ${call.method} ${call.url}`);
    });
    expect(await client(f).ensureTunnel("acc", "home")).toEqual({ id: "t-3", name: "home", created: true });
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("https://cf.test/accounts/acc/cfd_tunnel");
    expect(post.body).toEqual({ name: "home", config_src: "cloudflare" });
  });
});

describe("tunnel config", () => {
  it("getTunnelConfig strips the trailing http_status:404 catch-all", async () => {
    const { f } = fakeFetch((call) => {
      expect(call.url).toBe("https://cf.test/accounts/acc/cfd_tunnel/t-1/configurations");
      return json({
        success: true,
        result: {
          config: {
            ingress: [
              { hostname: "a.demo.example", service: "http://a:80", path: "/x" },
              { service: "http_status:404" },
            ],
          },
        },
      });
    });
    expect(await client(f).getTunnelConfig("acc", "t-1")).toEqual([
      { hostname: "a.demo.example", service: "http://a:80", path: "/x" },
    ]);
  });

  it("putTunnelConfig PUTs the ingress list verbatim", async () => {
    const { f, calls } = fakeFetch(() => json({ success: true, result: {} }));
    const rules = [
      { hostname: "b.demo.example", service: "http://b:81" },
      { service: "http_status:404" },
    ];
    await client(f).putTunnelConfig("acc", "t-1", rules);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toBe("https://cf.test/accounts/acc/cfd_tunnel/t-1/configurations");
    expect(calls[0].body).toEqual({ config: { ingress: rules } });
  });
});

describe("dns records", () => {
  it("upsertDnsRecord creates a proxied CNAME, no-ops on identical, PUTs on change", async () => {
    const store: { id: string; name: string; type: string; content: string; proxied: boolean; ttl?: number }[] = [];
    const { f, calls } = fakeFetch((call) => {
      if (call.method === "GET") {
        const name = /[?&]name=([^&]+)/.exec(call.url)?.[1];
        return json({ success: true, result: store.filter((r) => !name || r.name === decodeURIComponent(name)) });
      }
      if (call.method === "POST") {
        const b = call.body as (typeof store)[number];
        store.push({ ...b, id: `r-${store.length + 1}` });
        return json({ success: true, result: store.at(-1) });
      }
      if (call.method === "PUT") {
        const id = decodeURIComponent(call.url.split("/dns_records/")[1]);
        const idx = store.findIndex((r) => r.id === id);
        store[idx] = { ...store[idx], ...(call.body as object) };
        return json({ success: true, result: store[idx] });
      }
      throw new Error(`unexpected call ${call.method} ${call.url}`);
    });
    const c = client(f);
    const target = tunnelDnsTarget("t-1");

    const first = await c.upsertDnsRecord("z1", "photos.demo.example", target);
    expect(first).toEqual({ id: "r-1", created: true });
    const post = calls.find((x) => x.method === "POST")!;
    expect(post.url).toBe("https://cf.test/zones/z1/dns_records");
    expect(post.body).toMatchObject({
      type: "CNAME",
      name: "photos.demo.example",
      content: target,
      proxied: true,
      ttl: 1,
      comment: "Managed by Home",
    });

    // Identical proxied CNAME → only the GET, no write.
    calls.length = 0;
    expect(await c.upsertDnsRecord("z1", "photos.demo.example", target)).toEqual({ id: "r-1", created: false });
    expect(calls.every((x) => x.method === "GET")).toBe(true);

    // Changed target → PUT on the record's own URL.
    const next = tunnelDnsTarget("t-2");
    expect(await c.upsertDnsRecord("z1", "photos.demo.example", next)).toEqual({ id: "r-1", created: false });
    const put = calls.find((x) => x.method === "PUT")!;
    expect(put.url).toBe("https://cf.test/zones/z1/dns_records/r-1");
    expect(put.body).toMatchObject({ content: next, proxied: true });
    expect(store[0].content).toBe(next);
  });

  it("deleteDnsRecord removes only tunnel CNAMEs at that name", async () => {
    const records = [
      { id: "r1", name: "a.demo.example", type: "CNAME", content: "t-1.cfargotunnel.com", proxied: true },
      { id: "r2", name: "a.demo.example", type: "A", content: "1.2.3.4", proxied: false },
      { id: "r3", name: "a.demo.example", type: "CNAME", content: "other.example.com", proxied: true },
    ];
    const deleted: string[] = [];
    const { f } = fakeFetch((call) => {
      if (call.method === "GET") return json({ success: true, result: records });
      if (call.method === "DELETE") {
        deleted.push(call.url);
        return json({ success: true, result: {} });
      }
      throw new Error(`unexpected call ${call.method} ${call.url}`);
    });
    expect(await client(f).deleteDnsRecord("z1", "a.demo.example")).toBe(1);
    expect(deleted).toEqual(["https://cf.test/zones/z1/dns_records/r1"]);
  });
});

describe("error mapping", () => {
  const failing = (res: Response) =>
    client((async () => res) as typeof fetch);

  it("401 → bad_token, 403 → missing_permission (with the needed permission), 404 → not_found", async () => {
    await expect(
      failing(json({ errors: [{ code: 1000, message: "Invalid API Token" }] }, 401)).listZones(),
    ).rejects.toMatchObject({ name: "CloudflareError", code: "bad_token", status: 401 });

    await expect(
      failing(json({ errors: [{ code: 9109, message: "forbidden" }] }, 403)).listZones(),
    ).rejects.toMatchObject({ code: "missing_permission", status: 403, hint: expect.stringContaining("Zone") });

    await expect(failing(json({}, 404)).listDnsRecords("z1")).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("non-OK/non-JSON → provider_error; network failures → network_unreachable", async () => {
    await expect(failing(json({ success: false, errors: [{ message: "boom" }] }, 200)).listZones()).rejects.toMatchObject({
      code: "provider_error",
      status: 502,
    });
    await expect(failing(new Response("<html>proxy error</html>", { status: 502 })).listZones()).rejects.toMatchObject({
      code: "provider_error",
    });

    const down = createCloudflareClient("t", {
      fetch: (async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
      }) as typeof fetch,
      apiBase: "https://cf.test",
    });
    await expect(down.listZones()).rejects.toMatchObject({ code: "network_unreachable", status: 504 });
  });
});
