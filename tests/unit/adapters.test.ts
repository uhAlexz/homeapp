import { describe, it, expect } from "vitest";
import {
  type CloudflareAdapter,
  type McpToolContext,
  type McpToolDefinition,
  NotImplementedError,
  createMcpToolRegistry,
  getModule,
  modules,
  notImplemented,
} from "@/lib/adapters";

const ctx: McpToolContext = { userId: "u1", dryRun: false };

describe("module registry", () => {
  it("lists the six modules with unique slugs", () => {
    const slugs = modules.map((m) => m.slug);
    expect(slugs).toEqual(["cloudflare", "tailscale", "git", "importers", "minecraft", "mcp"]);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const m of modules) expect(m.status).toMatch(/^(available|coming-soon)$/);
  });

  it("looks up modules by slug", () => {
    expect(getModule("cloudflare")?.adapter).toBe("CloudflareAdapter");
    expect(getModule("mcp")?.name).toBe("MCP tools");
    expect(getModule("nope")).toBeUndefined();
  });
});

describe("createMcpToolRegistry", () => {
  const echo = {
    name: "echo_text",
    title: "Echo",
    description: "Returns its input.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    destructive: false,
    handler: async (input: { text: string }) => input.text.toUpperCase(),
  } satisfies McpToolDefinition<{ text: string }, string>;

  it("registers, lists, gets and invokes tools", async () => {
    const registry = createMcpToolRegistry();
    registry.register(echo);
    const listed = registry.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("handler");
    expect(listed[0]?.name).toBe("echo_text");
    expect(registry.get("echo_text")?.title).toBe("Echo");
    expect(await registry.invoke("echo_text", { text: "hi" }, ctx)).toEqual({ ok: true, output: "HI" });
  });

  it("unregisters tools", () => {
    const registry = createMcpToolRegistry();
    registry.register(echo);
    registry.unregister("echo_text");
    expect(registry.list()).toEqual([]);
    expect(registry.get("echo_text")).toBeUndefined();
  });

  it("rejects duplicate names", () => {
    const registry = createMcpToolRegistry();
    registry.register(echo);
    expect(() => registry.register(echo)).toThrow(/already registered/);
  });

  it("rejects non-snake_case names", () => {
    const registry = createMcpToolRegistry();
    for (const name of ["echoText", "Echo", "echo-text", "_echo", "echo__x", ""]) {
      expect(() => registry.register({ ...echo, name })).toThrow(/snake_case/);
    }
  });

  it("returns an error for unknown tools", async () => {
    const result = await createMcpToolRegistry().invoke("missing", {}, ctx);
    expect(result.ok).toBe(false);
  });

  it("catches handler errors", async () => {
    const registry = createMcpToolRegistry();
    registry.register({
      ...echo,
      name: "always_fails",
      handler: async () => {
        throw new Error("boom");
      },
    });
    expect(await registry.invoke("always_fails", {}, ctx)).toEqual({ ok: false, error: "boom" });
  });

  it("requires confirmation for confirm-gated destructive tools unless dry run", async () => {
    const registry = createMcpToolRegistry();
    registry.register({
      ...echo,
      name: "delete_everything",
      destructive: true,
      requiresConfirmation: true,
      handler: async (_input: unknown, c: McpToolContext) => (c.dryRun ? "would delete" : "deleted"),
    });
    expect((await registry.invoke("delete_everything", {}, ctx)).ok).toBe(false);
    expect(await registry.invoke("delete_everything", {}, { ...ctx, dryRun: true })).toEqual({
      ok: true,
      output: "would delete",
    });
    expect(await registry.invoke("delete_everything", {}, { ...ctx, confirmed: true })).toEqual({
      ok: true,
      output: "deleted",
    });
  });
});

describe("notImplemented", () => {
  it("throws NotImplementedError", () => {
    expect(() => notImplemented("listZones")).toThrow(NotImplementedError);
    expect(() => notImplemented("listZones")).toThrow(/listZones/);
  });
});

describe("adapter interfaces", () => {
  it("a stub satisfies CloudflareAdapter", async () => {
    const stub = {
      id: "cloudflare",
      displayName: "Cloudflare",
      configure: async () => notImplemented("configure"),
      healthCheck: async () => ({ ok: false, message: "stub", checkedAt: new Date().toISOString() }),
      listZones: async () => notImplemented("listZones"),
      listDnsRecords: async () => notImplemented("listDnsRecords"),
      upsertDnsRecord: async () => notImplemented("upsertDnsRecord"),
      deleteDnsRecord: async () => notImplemented("deleteDnsRecord"),
      listTunnels: async () => notImplemented("listTunnels"),
      createTunnel: async () => notImplemented("createTunnel"),
      configureTunnelIngress: async () => notImplemented("configureTunnelIngress"),
      deleteTunnel: async () => notImplemented("deleteTunnel"),
      exposeProject: async () => notImplemented("exposeProject"),
    } satisfies CloudflareAdapter;

    expect((await stub.healthCheck()).ok).toBe(false);
    await expect(stub.listZones()).rejects.toBeInstanceOf(NotImplementedError);
  });
});
