import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { projects, stacks } from "@/lib/db/schema";
import { resetDeployEngineForTests, waitForDeployment } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { loadersForServerType, searchModrinth, fetchModFile } from "@/lib/minecraft/modrinth";
import { isClientOnlyFile, previewPackZip, safePackPath } from "@/lib/minecraft/mrpack";
import {
  createMinecraftServer,
  deleteMinecraftServer,
  getMinecraftServer,
  importMinecraftPack,
  installServerMod,
  listServerModVersions,
  previewMinecraftPack,
  renameMinecraftServer,
  searchServerMods,
} from "@/lib/minecraft/service";
import type { CreateServerInput } from "@/lib/adapters/minecraft";

let db: Db;
let dir: string;
let docker: MockDockerClient;
let runner: MockComposeRunner;

const savedDir = process.env.HOME_DATA_DIR;
beforeAll(() => {
  process.env.HOME_DATA_DIR = mkdtempSync(path.join(tmpdir(), "home-mc2-env-"));
});
afterAll(() => {
  if (savedDir === undefined) delete process.env.HOME_DATA_DIR;
  else process.env.HOME_DATA_DIR = savedDir;
});

beforeEach(() => {
  resetDeployEngineForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-mc2-dir-"));
  docker = createMockDocker({ dataDir: dir });
  runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
});

const deps = () => ({ db, dataDir: dir, docker, runner });

const JAVA: CreateServerInput = { name: "modded-1", edition: "java", type: "paper", version: "1.20.4", eula: true };
const FABRIC: CreateServerInput = { name: "fabric-1", edition: "java", type: "fabric", version: "1.20.4", eula: true, port: 25566 };
const BEDROCK: CreateServerInput = { name: "bedrock-1", edition: "bedrock", type: "bedrock", version: "latest", eula: true };

// ---------------------------------------------------------------------------
// Minimal zip writer for pack fixtures (stored + deflated entries)
// ---------------------------------------------------------------------------

interface ZipSpec {
  name: string;
  data: Buffer;
  /** 0 = stored, 8 = deflated. */
  method?: 0 | 8;
}

function buildZip(entries: ZipSpec[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const compressed = e.method === 8 ? deflateRawSync(e.data) : e.data;
    const crc = createHash("md5").update(e.data).digest().readUInt32LE(0); // reader doesn't check it

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(e.method ?? 0, 8);
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0, 12); // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra len
    locals.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8); // flags
    central.writeUInt16LE(e.method ?? 0, 10);
    central.writeUInt16LE(0, 12); // time
    central.writeUInt16LE(0, 14); // date
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra len
    central.writeUInt16LE(0, 32); // comment len
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + compressed.length;
  }

  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, cd, eocd]);
}

function sha512(data: Buffer | string): string {
  return createHash("sha512").update(data).digest("hex");
}

const LITHIUM_JAR = Buffer.from("fake lithium jar bytes", "utf8");

function mrpackFixture(): Buffer {
  const index = {
    formatVersion: 1,
    game: "minecraft",
    name: "Test Pack",
    versionId: "1.0.0",
    summary: "A test modpack",
    files: [
      {
        path: "mods/lithium.jar",
        hashes: { sha512: sha512(LITHIUM_JAR) },
        env: { client: "optional", server: "required" },
        downloads: ["https://cdn.test/lithium.jar"],
        fileSize: LITHIUM_JAR.length,
      },
      {
        path: "mods/sodium.jar",
        hashes: { sha512: sha512("sodium") },
        env: { client: "required", server: "unsupported" },
        downloads: ["https://cdn.test/sodium.jar"],
        fileSize: 10,
      },
      {
        path: "mods/optifine.jar",
        hashes: {},
        env: { client: "required", server: "optional" },
        downloads: ["https://cdn.test/optifine.jar"],
        fileSize: 10,
      },
      {
        path: "mods/no-url.jar",
        hashes: {},
        downloads: [],
      },
      {
        // Traversal: the parser must drop this entry entirely.
        path: "../evil.jar",
        hashes: {},
        downloads: ["https://cdn.test/evil.jar"],
      },
    ],
    dependencies: { minecraft: "1.20.4", "fabric-loader": "0.15.7" },
  };
  return buildZip([
    { name: "modrinth.index.json", data: Buffer.from(JSON.stringify(index), "utf8"), method: 8 },
    { name: "overrides/config/test.toml", data: Buffer.from("key = true\n", "utf8") },
    { name: "client-overrides/options.txt", data: Buffer.from("gamma:1\n", "utf8") },
    { name: "overrides/../evil.txt", data: Buffer.from("nope\n", "utf8") },
  ]);
}

function mmcFixture(): Buffer {
  const pack = {
    formatVersion: 1,
    components: [
      { uid: "net.minecraft", version: "1.20.4", cachedName: "Minecraft" },
      { uid: "net.fabricmc.fabric-loader", version: "0.15.7", cachedName: "Fabric Loader" },
      { uid: "org.lwjgl", version: "3.3.2", cachedName: "LWJGL 3" },
    ],
  };
  return buildZip([
    { name: "mmc-pack.json", data: Buffer.from(JSON.stringify(pack), "utf8") },
    { name: "instance.cfg", data: Buffer.from("InstanceType=OneSix\nname=My Prism Instance\n", "utf8") },
    { name: "minecraft/options.txt", data: Buffer.from("gamma:1\n", "utf8") },
    { name: "minecraft/mods/lithium.jar", data: LITHIUM_JAR },
  ]);
}

/** fetch stub routing Modrinth calls + cdn downloads (first matching substring wins). */
function fakeFetch(handlers: Record<string, () => { status?: number; json?: unknown; bytes?: Buffer }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [match, handler] of Object.entries(handlers)) {
      if (url.includes(match)) {
        const out = handler();
        const raw: unknown = out.bytes;
        const body: BodyInit =
          typeof raw === "string"
            ? raw
            : raw instanceof Buffer || raw instanceof Uint8Array
              ? new Uint8Array(raw)
              : (out.json !== undefined ? JSON.stringify(out.json) : "");
        return new Response(body, {
          status: out.status ?? 200,
          headers: out.json !== undefined ? { "content-type": "application/json" } : undefined,
        });
      }
    }
    return new Response("not stubbed", { status: 500 });
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------
// Loader mapping
// ---------------------------------------------------------------------------

describe("loadersForServerType", () => {
  it("maps server types to Modrinth kinds + loaders, null for vanilla/bedrock", () => {
    expect(loadersForServerType("paper")).toEqual({ kind: "plugin", loaders: ["paper", "paper", "bukkit", "spigot", "purpur"] });
    expect(loadersForServerType("purpur")?.kind).toBe("plugin");
    expect(loadersForServerType("fabric")).toEqual({ kind: "mod", loaders: ["fabric", "quilt"] });
    expect(loadersForServerType("forge")?.loaders).toContain("neoforge");
    expect(loadersForServerType("vanilla")).toBeNull();
    expect(loadersForServerType("bedrock")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// searchModrinth / fetchModFile via fake fetch
// ---------------------------------------------------------------------------

describe("searchModrinth", () => {
  it("queries Modrinth with kind + loader facets and drops client-only hits", async () => {
    let url = "";
    const fetcher = (async (input: RequestInfo | URL) => {
      url = String(input);
      return new Response(
        JSON.stringify({
          hits: [
            { project_id: "p1", slug: "viaversion", title: "ViaVersion", downloads: 100, server_side: "required" },
            { project_id: "p2", slug: "clientmod", title: "ClientMod", server_side: "unsupported" },
          ],
          total_hits: 2,
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const out = await searchModrinth(
      { query: "via", kind: "plugin", loaders: ["paper", "bukkit"], gameVersion: "1.20.4" },
      { fetch: fetcher, demo: false },
    );
    expect(out.hits.map((h) => h.slug)).toEqual(["viaversion"]);
    const parsed = new URL(url);
    const facets = JSON.parse(parsed.searchParams.get("facets")!);
    // Plugins can publish under either project type on Modrinth.
    expect(facets).toContainEqual(["project_type:plugin", "project_type:mod"]);
    expect(facets).toContainEqual(["categories:paper", "categories:bukkit"]);
    expect(facets).toContainEqual(["versions:1.20.4"]);
  });

  it("wraps network and non-2xx failures in a 502 ServiceError", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    await expect(searchModrinth({ query: "", kind: "mod" }, { fetch: down, demo: false })).rejects.toMatchObject({
      status: 502,
      code: "modrinth_unreachable",
    });
    const fiveOhOne = (async () => new Response("oops", { status: 503 })) as typeof fetch;
    await expect(searchModrinth({ query: "", kind: "mod" }, { fetch: fiveOhOne, demo: false })).rejects.toMatchObject({
      status: 502,
      code: "modrinth_error",
    });
  });
});

describe("fetchModFile", () => {
  const versionList = [
    {
      id: "v2",
      name: "2.0",
      version_number: "2.0",
      date_published: "2024-06-01T00:00:00Z",
      files: [{ url: "https://cdn.test/lithium-2.0.jar", filename: "lithium-2.0.jar", primary: true, size: LITHIUM_JAR.length, hashes: { sha512: sha512(LITHIUM_JAR) } }],
    },
    {
      id: "v1",
      name: "1.0",
      version_number: "1.0",
      date_published: "2024-01-01T00:00:00Z",
      files: [{ url: "https://cdn.test/lithium-1.0.jar", filename: "lithium-1.0.jar", primary: true, size: 9, hashes: {} }],
    },
  ];

  it("picks the newest compatible version and verifies the sha512", async () => {
    const fetcher = fakeFetch({
      "/project/lithium/version": () => ({ json: versionList }),
      "/project/lithium": () => ({ json: { id: "lithium", slug: "lithium", title: "Lithium", project_type: "mod", server_side: "optional" } }),
      "cdn.test/lithium-2.0.jar": () => ({ bytes: LITHIUM_JAR }),
    });
    const file = await fetchModFile("lithium", { kind: "mod", loaders: ["fabric"], gameVersion: "1.20.4" }, { fetch: fetcher, demo: false });
    expect(file.versionName).toBe("2.0");
    expect(file.fileName).toBe("lithium-2.0.jar");
    expect(file.data).toEqual(LITHIUM_JAR);
  });

  it("rejects client-only projects and kind mismatches before downloading", async () => {
    const clientOnly = fakeFetch({
      "/project/sodium": () => ({ json: { id: "sodium", slug: "sodium", title: "Sodium", project_type: "mod", server_side: "unsupported" } }),
    });
    await expect(
      fetchModFile("sodium", { kind: "mod", loaders: ["fabric"] }, { fetch: clientOnly, demo: false }),
    ).rejects.toMatchObject({ status: 400, code: "client_only" });

    const wrongKind = fakeFetch({
      "/project/somepack": () => ({ json: { id: "somepack", slug: "somepack", title: "SomePack", project_type: "resourcepack", server_side: "optional" } }),
      "/project/via": () => ({ json: { id: "via", slug: "viaversion", title: "ViaVersion", project_type: "plugin", server_side: "required" } }),
    });
    // A resource pack can never run on a server.
    await expect(
      fetchModFile("somepack", { kind: "plugin", loaders: ["paper"] }, { fetch: wrongKind, demo: false }),
    ).rejects.toMatchObject({ status: 400, code: "kind_mismatch" });
    // A plugin-typed project can't be a mod loader's mod.
    await expect(
      fetchModFile("via", { kind: "mod", loaders: ["fabric"] }, { fetch: wrongKind, demo: false }),
    ).rejects.toMatchObject({ status: 400, code: "kind_mismatch" });
  });

  it("allows mod-typed projects for plugin servers — the loader query decides (WorldEdit-style)", async () => {
    const fetcher = fakeFetch({
      "/project/worldedit/version": () => ({ json: versionList }),
      "/project/worldedit": () => ({ json: { id: "worldedit", slug: "worldedit", title: "WorldEdit", project_type: "mod", server_side: "required" } }),
      "cdn.test/lithium-2.0.jar": () => ({ bytes: LITHIUM_JAR }),
    });
    const file = await fetchModFile(
      "worldedit",
      { kind: "plugin", loaders: ["paper", "bukkit", "spigot"] },
      { fetch: fetcher, demo: false },
    );
    expect(file.title).toBe("WorldEdit");
    expect(file.fileName).toBe("lithium-2.0.jar");
  });

  it("404s when no version matches the loader/game-version filters", async () => {
    const fetcher = fakeFetch({
      "/project/lithium/version": () => ({ json: [] }),
      "/project/lithium": () => ({ json: { id: "lithium", slug: "lithium", title: "Lithium", project_type: "mod", server_side: "optional" } }),
    });
    await expect(
      fetchModFile("lithium", { kind: "mod", loaders: ["fabric"], gameVersion: "1.7.10" }, { fetch: fetcher, demo: false }),
    ).rejects.toMatchObject({ status: 404, code: "no_compatible_version" });
  });

  it("502s on checksum mismatch", async () => {
    const fetcher = fakeFetch({
      "/project/lithium/version": () => ({ json: versionList }),
      "/project/lithium": () => ({ json: { id: "lithium", slug: "lithium", title: "Lithium", project_type: "mod", server_side: "optional" } }),
      "cdn.test/lithium-2.0.jar": () => ({ bytes: Buffer.from("corrupt", "utf8") }),
    });
    await expect(
      fetchModFile("lithium", { kind: "mod", loaders: ["fabric"] }, { fetch: fetcher, demo: false }),
    ).rejects.toMatchObject({ status: 502, code: "checksum_failed" });
  });
});

// ---------------------------------------------------------------------------
// Service-level mods: search + install through a real server stack
// ---------------------------------------------------------------------------

describe("searchServerMods / installServerMod", () => {
  it("searches plugins for a Paper server and installs into data/plugins", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);

    const versionList = [
      {
        id: "v1",
        version_number: "5.0.0",
        date_published: "2024-06-01T00:00:00Z",
        files: [{ url: "https://cdn.test/via.jar", filename: "ViaVersion-5.0.0.jar", primary: true, size: LITHIUM_JAR.length, hashes: { sha512: sha512(LITHIUM_JAR) } }],
      },
    ];
    const fetcher = fakeFetch({
      "/search": () => ({
        json: { hits: [{ project_id: "via", slug: "viaversion", title: "ViaVersion", downloads: 10, server_side: "required" }], total_hits: 1 },
      }),
      "/project/via/version": () => ({ json: versionList }),
      "/project/via": () => ({ json: { id: "via", slug: "viaversion", title: "ViaVersion", project_type: "plugin", server_side: "required" } }),
      "cdn.test/via.jar": () => ({ bytes: LITHIUM_JAR }),
    });
    const d = { ...deps(), modrinth: { fetch: fetcher, demo: false } };

    const result = await searchServerMods(server.id, "via", {}, d);
    expect(result.kind).toBe("plugin");
    expect(result.hits[0].slug).toBe("viaversion");

    const { installed } = await installServerMod(server.id, "via", {}, d);
    expect(installed.path).toBe("plugins/ViaVersion-5.0.0.jar");

    const [project] = await db.select().from(projects).where(eq(projects.slug, "minecraft"));
    const [stack] = await db.select().from(stacks).where(eq(stacks.id, server.id));
    const jar = path.join(dir, "projects", project.slug, stack.slug, "data", "plugins", "ViaVersion-5.0.0.jar");
    expect(readFileSync(jar)).toEqual(LITHIUM_JAR);
  });

  it("installs mods (not plugins) into data/mods on Fabric", async () => {
    const { server, deployment } = await createMinecraftServer(FABRIC, deps());
    await waitForDeployment(deployment.id);
    const fetcher = fakeFetch({
      "/project/lithium/version": () => ({
        json: [{ id: "v1", version_number: "0.12", date_published: "2024-01-01", files: [{ url: "https://cdn.test/l.jar", filename: "lithium.jar", primary: true, hashes: {} }] }],
      }),
      "/project/lithium": () => ({ json: { id: "lithium", slug: "lithium", title: "Lithium", project_type: "mod", server_side: "optional" } }),
      "cdn.test/l.jar": () => ({ bytes: LITHIUM_JAR }),
    });
    const { installed } = await installServerMod(server.id, "lithium", {}, { ...deps(), modrinth: { fetch: fetcher, demo: false } });
    expect(installed.kind).toBe("mod");
    expect(installed.path).toBe("mods/lithium.jar");
  });

  it("installs a pinned version and lists compatible versions", async () => {
    const { server, deployment } = await createMinecraftServer(FABRIC, deps());
    await waitForDeployment(deployment.id);
    const fetcher = fakeFetch({
      "/project/lithium/version": () => ({
        json: [
          { id: "v2", version_number: "0.13", date_published: "2024-02-01", files: [{ url: "https://cdn.test/l2.jar", filename: "lithium-new.jar", primary: true, hashes: {} }] },
          { id: "v1", version_number: "0.12", date_published: "2024-01-01", files: [{ url: "https://cdn.test/l.jar", filename: "lithium.jar", primary: true, hashes: {} }] },
        ],
      }),
      "/project/lithium": () => ({ json: { id: "lithium", slug: "lithium", title: "Lithium", project_type: "mod", server_side: "optional" } }),
      "cdn.test/l2.jar": () => ({ bytes: LITHIUM_JAR }),
      "cdn.test/l.jar": () => ({ bytes: LITHIUM_JAR }),
    });
    const d = { ...deps(), modrinth: { fetch: fetcher, demo: false } };

    const { versions } = await listServerModVersions(server.id, "lithium", d);
    expect(versions.map((v) => v.id)).toEqual(["v2", "v1"]);
    expect(versions[0].versionNumber).toBe("0.13");

    // Pin the older version — the pinned file wins over the newest.
    const { installed } = await installServerMod(server.id, "lithium", { versionId: "v1" }, d);
    expect(installed.path).toBe("mods/lithium.jar");
    expect(installed.versionName).toBe("0.12");

    // An id outside the compatible list 404s with the pinned message.
    await expect(installServerMod(server.id, "lithium", { versionId: "nope" }, d)).rejects.toMatchObject({
      status: 404,
      code: "no_compatible_version",
    });
  });

  it("400s on vanilla and Bedrock servers for both search and install", async () => {
    const vanilla = await createMinecraftServer({ ...JAVA, name: "vanilla-1", type: "vanilla", port: 25567 }, deps());
    await waitForDeployment(vanilla.deployment.id);
    const bedrock = await createMinecraftServer(BEDROCK, deps());
    await waitForDeployment(bedrock.deployment.id);
    const d = { ...deps(), modrinth: { demo: false } };

    await expect(searchServerMods(vanilla.server.id, "", {}, d)).rejects.toMatchObject({ status: 400, code: "unsupported_type" });
    await expect(installServerMod(vanilla.server.id, "x", {}, d)).rejects.toMatchObject({ status: 400, code: "unsupported_type" });
    await expect(searchServerMods(bedrock.server.id, "", {}, d)).rejects.toMatchObject({ status: 400, code: "unsupported_type" });
    await expect(installServerMod(bedrock.server.id, "x", {}, d)).rejects.toMatchObject({ status: 400, code: "unsupported_type" });
  });
});

// ---------------------------------------------------------------------------
// Pack parsing (pure)
// ---------------------------------------------------------------------------

describe("pack preview (pure)", () => {
  it("parses an .mrpack: index + overrides, skipping client-only entries", () => {
    const preview = previewPackZip(mrpackFixture());
    expect(preview.kind).toBe("mrpack");
    expect(preview.name).toBe("Test Pack");
    expect(preview.suggested).toEqual({ type: "fabric", loader: "fabric-loader", version: "1.20.4" });

    const byPath = new Map(preview.files.map((f) => [f.path, f]));
    expect(byPath.get("mods/lithium.jar")?.skip).toBeUndefined();
    expect(byPath.get("mods/sodium.jar")?.skip).toBe("client-side only");
    expect(byPath.get("mods/optifine.jar")?.skip).toBe("client-side only");
    expect(byPath.get("config/test.toml")?.source).toBe("override");
    expect(byPath.get("options.txt")?.skip).toBe("client-side only");
    // Traversal entries never make it into the file list.
    expect(byPath.has("../evil.jar")).toBe(false);
    expect(byPath.has("evil.txt")).toBe(false);
  });

  it("parses a Prism/MMC export: suggestion + minecraft/ files", () => {
    const preview = previewPackZip(mmcFixture());
    expect(preview.kind).toBe("mmc");
    expect(preview.name).toBe("My Prism Instance");
    expect(preview.suggested).toMatchObject({ type: "fabric", loader: "fabric-loader", version: "1.20.4", name: "My Prism Instance" });
    expect(preview.files.map((f) => f.path).sort()).toEqual(["mods/lithium.jar", "options.txt"]);
  });

  it("rejects non-zips and unrecognized zips", () => {
    expect(() => previewPackZip(Buffer.from("not a zip at all"))).toThrowError(expect.objectContaining({ status: 400 }));
    const plain = buildZip([{ name: "readme.txt", data: Buffer.from("hi") }]);
    expect(() => previewPackZip(plain)).toThrowError(expect.objectContaining({ status: 400, code: "unknown_pack" }));
    expect(() => previewMinecraftPack(Buffer.alloc(0))).toThrowError(expect.objectContaining({ status: 400, code: "empty_pack" }));
  });

  it("safePackPath confines paths and drops escapes", () => {
    expect(safePackPath("mods/x.jar")).toBe("mods/x.jar");
    expect(safePackPath("./mods\\x.jar")).toBe("mods/x.jar");
    expect(safePackPath("../evil.jar")).toBeNull();
    expect(safePackPath("mods/../../evil.jar")).toBeNull();
    expect(safePackPath("C:/evil.jar")).toBeNull();
    expect(safePackPath("")).toBeNull();
    expect(isClientOnlyFile({ path: "a", downloads: [], server: "unsupported" })).toBe(true);
    expect(isClientOnlyFile({ path: "a", downloads: [], server: "optional", client: "required" })).toBe(true);
    expect(isClientOnlyFile({ path: "a", downloads: [], server: "required", client: "required" })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Pack import onto a server
// ---------------------------------------------------------------------------

describe("importMinecraftPack", () => {
  it("installs server-side files + overrides into data/, skipping client-only", async () => {
    const { server, deployment } = await createMinecraftServer(FABRIC, deps());
    await waitForDeployment(deployment.id);

    const fetcher = fakeFetch({
      "cdn.test/lithium.jar": () => ({ bytes: LITHIUM_JAR }),
    });
    const result = await importMinecraftPack(server.id, mrpackFixture(), { ...deps(), modrinth: { fetch: fetcher, demo: false } });

    expect(result.kind).toBe("mrpack");
    expect(result.imported).toBe(true);
    expect(result.installed).toBe(2); // lithium.jar + overrides/config/test.toml
    expect(result.skipped).toHaveLength(3); // sodium, optifine, client-overrides/options.txt
    expect(result.skipped.every((s) => s.reason === "client-side only")).toBe(true);
    expect(result.failed).toHaveLength(1); // no-url.jar has no download URL
    expect(result.failed[0].path).toBe("mods/no-url.jar");

    const [project] = await db.select().from(projects).where(eq(projects.slug, "minecraft"));
    const [stack] = await db.select().from(stacks).where(eq(stacks.id, server.id));
    const dataDir = path.join(dir, "projects", project.slug, stack.slug, "data");
    expect(readFileSync(path.join(dataDir, "mods", "lithium.jar"))).toEqual(LITHIUM_JAR);
    expect(readFileSync(path.join(dataDir, "config", "test.toml"), "utf8")).toBe("key = true\n");
    expect(existsSync(path.join(dataDir, "mods", "sodium.jar"))).toBe(false);
    expect(existsSync(path.join(dataDir, "options.txt"))).toBe(false);
    // Traversal never escaped the data dir.
    expect(existsSync(path.join(dataDir, "..", "evil.txt"))).toBe(false);
    expect(existsSync(path.join(dataDir, "evil.txt"))).toBe(false);
  });

  it("marks checksum failures as failed, not installed", async () => {
    const { server, deployment } = await createMinecraftServer(FABRIC, deps());
    await waitForDeployment(deployment.id);
    const fetcher = fakeFetch({
      "cdn.test/lithium.jar": () => ({ bytes: Buffer.from("tampered", "utf8") }),
    });
    const result = await importMinecraftPack(server.id, mrpackFixture(), { ...deps(), modrinth: { fetch: fetcher, demo: false } });
    expect(result.failed.map((f) => f.path)).toContain("mods/lithium.jar");
    expect(result.failed.find((f) => f.path === "mods/lithium.jar")?.reason).toBe("Checksum mismatch.");
  });

  it("rejects a pack whose loader doesn't match the server type", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps()); // paper
    await waitForDeployment(deployment.id);
    await expect(importMinecraftPack(server.id, mrpackFixture(), deps())).rejects.toMatchObject({
      status: 400,
      code: "loader_mismatch",
    });
  });

  it("returns a suggestion (not an import) for MMC exports and refuses Bedrock", async () => {
    const { server, deployment } = await createMinecraftServer(FABRIC, deps());
    await waitForDeployment(deployment.id);
    const result = await importMinecraftPack(server.id, mmcFixture(), deps());
    expect(result).toMatchObject({ kind: "mmc", imported: false, installed: 0 });
    expect(result.suggested).toMatchObject({ type: "fabric", version: "1.20.4" });

    const bedrock = await createMinecraftServer(BEDROCK, deps());
    await waitForDeployment(bedrock.deployment.id);
    await expect(importMinecraftPack(bedrock.server.id, mmcFixture(), deps())).rejects.toMatchObject({
      status: 400,
      code: "bedrock_pack",
    });
  });
});

// ---------------------------------------------------------------------------
// Rename / delete
// ---------------------------------------------------------------------------

describe("renameMinecraftServer / deleteMinecraftServer", () => {
  it("renames the stack and validates the name", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);

    const renamed = await renameMinecraftServer(server.id, "  survival-two  ", deps());
    expect(renamed.name).toBe("survival-two");
    expect((await getMinecraftServer(server.id, deps())).name).toBe("survival-two");

    await expect(renameMinecraftServer(server.id, "ab", deps())).rejects.toMatchObject({ status: 400, field: "name" });
    await expect(renameMinecraftServer(server.id, "bad!!", deps())).rejects.toMatchObject({ status: 400, field: "name" });
    await expect(renameMinecraftServer("nope", "fine-name", deps())).rejects.toMatchObject({ status: 404 });
  });

  it("deletes the stack, its containers and the managed dir", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);
    const [stack] = await db.select().from(stacks).where(eq(stacks.id, server.id));
    const stackDir = path.dirname(stack.composePath!);
    expect(existsSync(stackDir)).toBe(true);

    const out = await deleteMinecraftServer(server.id, { down: true }, deps());
    expect(out.removedFiles).toBe(true);
    expect(await db.select().from(stacks).where(eq(stacks.id, server.id))).toHaveLength(0);
    expect(existsSync(stackDir)).toBe(false);
    const containers = await docker.listContainers();
    expect(containers.some((c) => c.composeProject === stack.composeProject)).toBe(false);
    await expect(getMinecraftServer(server.id, deps())).rejects.toMatchObject({ status: 404 });
  });
});
