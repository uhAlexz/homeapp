import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { deployments, projects, stacks } from "@/lib/db/schema";
import { resetDeployEngineForTests } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import type { ContainerSummary, DockerClient } from "@/lib/docker/types";
import {
  adoptMinecraftServer,
  createMinecraftServer,
  detectMinecraftCandidates,
  listMinecraftServers,
  runMinecraftAction,
  sendMinecraftCommand,
} from "@/lib/minecraft/service";
import type { CreateServerInput } from "@/lib/adapters/minecraft";

let db: Db;
let dir: string;
let docker: MockDockerClient;
let runner: MockComposeRunner;

const savedDir = process.env.HOME_DATA_DIR;
beforeAll(() => {
  process.env.HOME_DATA_DIR = mkdtempSync(path.join(tmpdir(), "home-mca-env-"));
});
afterAll(() => {
  if (savedDir === undefined) delete process.env.HOME_DATA_DIR;
  else process.env.HOME_DATA_DIR = savedDir;
});

beforeEach(() => {
  resetDeployEngineForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-mca-dir-"));
  docker = createMockDocker({ dataDir: dir });
  runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
});

const deps = () => ({ db, dataDir: dir, docker, runner });

const JAVA: CreateServerInput = { name: "fresh-1", edition: "java", type: "vanilla", version: "latest", eula: true };

// ---------------------------------------------------------------------------
// Fixtures: standalone containers + minimal DockerClient stubs
// ---------------------------------------------------------------------------

let cid = 0;
function container(partial: Partial<ContainerSummary> & { name: string }): ContainerSummary {
  return {
    id: `stub-${++cid}-${partial.name}`,
    image: "custom/image:latest",
    imageId: `sha256:${partial.name}`,
    state: "running",
    status: "Up 2 hours",
    labels: {},
    createdAt: Date.now(),
    ...partial,
  };
}

/**
 * A minimal DockerClient over an in-memory container list — for standalone
 * containers (no compose labels) that MockDockerClient can't create, and for
 * exec/inspect behaviour the mock doesn't simulate.
 */
function fakeDocker(
  containers: ContainerSummary[],
  opts: {
    env?: Record<string, Record<string, string>>;
    cmd?: Record<string, string[]>;
    mode?: "demo" | "docker";
  } = {},
): DockerClient {
  const byId = new Map(containers.map((c) => [c.id, c]));
  const must = (id: string): ContainerSummary => {
    const c = byId.get(id);
    if (!c) throw new Error(`No such container: ${id}`);
    return c;
  };
  return {
    mode: opts.mode ?? "demo",
    ping: async () => true,
    listContainers: async () => containers,
    inspectContainer: async (id) => {
      const c = must(id);
      return {
        id: c.id,
        name: c.name,
        mounts: [],
        ...(opts.env?.[id] ? { env: { ...opts.env[id] } } : {}),
        ...(opts.cmd?.[id] ? { cmd: [...opts.cmd[id]] } : {}),
      };
    },
    getStats: async () => null,
    start: async (id) => {
      must(id).state = "running";
    },
    stop: async (id) => {
      must(id).state = "exited";
    },
    restart: async (id) => {
      must(id).state = "running";
    },
    logs: async () => [],
    diskUsage: async () => {
      throw new Error("unused");
    },
    removeContainer: async () => {},
    removeImage: async () => {},
    removeVolume: async () => {},
    pruneBuildCache: async (ids) => ({ reclaimedBytes: 0, results: ids.map((id) => ({ id, ok: true })) }),
    ensureSystemContainer: async () => {
      throw new Error("unused");
    },
    listNetworks: async () => [],
    connectNetwork: async () => {},
    disconnectNetwork: async () => {},
    containerNetworks: async () => [],
    runEphemeral: async () => {
      throw new Error("unused");
    },
    // A custom java container has no rcon-cli — the exec "fails" like Docker's.
    execInContainer: async (_id, cmd) => ({
      exitCode: 126,
      output: `OCI runtime exec failed: exec failed: unable to start container process: exec: "${cmd[0]}": executable file not found: unknown`,
    }),
    sendInput: async () => undefined,
  };
}

async function seedProject(projectId: string, composeProject: string) {
  await db.insert(projects).values({
    id: projectId,
    name: `Project ${projectId}`,
    slug: `slug-${projectId}`,
    kind: "folder",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(stacks).values({
    id: `s-${projectId}`,
    projectId,
    name: "Stack",
    slug: "stack",
    composeProject,
    source: "local",
    managed: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

describe("detectMinecraftCandidates", () => {
  it("flags itzg compose apps by image (java + bedrock) and ignores the seeds", async () => {
    docker.upsertComposeProject(
      "minecraft-gc-server-rwptu6",
      [{ name: "server", image: "itzg/minecraft-server:java21", ports: [{ target: 25565, published: 25565, protocol: "tcp" }] }],
      "/srv/mc-gc/compose.yaml",
    );
    docker.upsertComposeProject(
      "minecraft-bedrock-x9",
      [{ name: "server", image: "itzg/minecraft-bedrock-server:latest", ports: [{ target: 19132, published: 19132, protocol: "udp" }] }],
      "/srv/mc-bedrock/compose.yaml",
    );
    const found = await detectMinecraftCandidates(docker, { db });
    const keys = found.map((c) => c.key);
    expect(keys).toEqual(["minecraft-bedrock-x9", "minecraft-gc-server-rwptu6"]);
    expect(found.find((c) => c.key === "minecraft-gc-server-rwptu6")).toMatchObject({
      edition: "java",
      port: 25565,
      standalone: false,
      composeProject: "minecraft-gc-server-rwptu6",
      composeConfigFile: "/srv/mc-gc/compose.yaml",
    });
    expect(found.find((c) => c.key === "minecraft-bedrock-x9")).toMatchObject({ edition: "bedrock", port: 19132 });
  });

  it("flags a bare java container by its published game port", async () => {
    const d = fakeDocker([
      container({ name: "gcminecraft", image: "eclipse-temurin:25-jre", ports: [{ privatePort: 25565, publicPort: 25565, type: "tcp" }] }),
    ]);
    const found = await detectMinecraftCandidates(d, { db });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      key: "gcminecraft",
      standalone: true,
      edition: "java",
      port: 25565,
      reason: "Port 25565",
    });
  });

  it("flags a bedrock-only container by its udp port", async () => {
    const d = fakeDocker([
      container({ name: "kids-bedrock", image: "custom/bedrock:latest", ports: [{ privatePort: 19132, publicPort: 19132, type: "udp" }] }),
    ]);
    const found = await detectMinecraftCandidates(d, { db });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ key: "kids-bedrock", edition: "bedrock", port: 19132 });
  });

  it("falls back to inspect env only when image and ports give no signal", async () => {
    const mc = container({ name: "gcminecraft", image: "eclipse-temurin:25-jre" });
    const other = container({ name: "plain-redis", image: "redis:7" });
    const d = fakeDocker([mc, other], { env: { [mc.id]: { EULA: "TRUE", JAVA_OPTS: "-Xmx2G" } } });
    const found = await detectMinecraftCandidates(d, { db });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ key: "gcminecraft", reason: "EULA env", edition: "java" });
  });

  it("flags a host-networked bare java server by its server.jar command", async () => {
    // network_mode: host → no published ports, no env vars — the only signal
    // left is `java … -jar server.jar` in Config.Cmd (real Dokploy egg shape).
    const mc = container({ name: "gcminecraft", image: "eclipse-temurin:25-jre" });
    const d = fakeDocker([mc, container({ name: "plain-redis", image: "redis:7" })], {
      cmd: {
        [mc.id]: [
          "java",
          "-Xms4G",
          "-Xmx4G",
          "--add-modules=jdk.incubator.vector",
          "-jar",
          "server.jar",
          "--nogui",
        ],
      },
    });
    const found = await detectMinecraftCandidates(d, { db });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ key: "gcminecraft", edition: "java", reason: "server.jar command" });
  });

  it("excludes workloads already claimed by any stack", async () => {
    docker.upsertComposeProject(
      "claimed-mc",
      [{ name: "server", image: "itzg/minecraft-server" }],
      "/srv/mc/compose.yaml",
    );
    await seedProject("p-claimed", "claimed-mc");
    const found = await detectMinecraftCandidates(docker, { db });
    expect(found.map((c) => c.key)).not.toContain("claimed-mc");
  });
});

// ---------------------------------------------------------------------------
// Adoption
// ---------------------------------------------------------------------------

describe("adoptMinecraftServer", () => {
  it("creates a local stack bound to the compose project — no files, no deploy", async () => {
    docker.upsertComposeProject(
      "minecraft-gc-server-rwptu6",
      [{ name: "server", image: "eclipse-temurin:25-jre", ports: [{ target: 25565, published: 25565, protocol: "tcp" }] }],
      "/nonexistent-dir/compose.yaml",
    );
    const { server } = await adoptMinecraftServer({ key: "minecraft-gc-server-rwptu6" }, deps());
    expect(server.name).toBe("minecraft-gc-server-rwptu6");
    expect(server.edition).toBe("java");
    expect(server.port).toBe(25565);
    expect(server.status).toBe("running");
    expect(server.containerId).toBeTruthy();

    const [project] = await db.select().from(projects).where(eq(projects.slug, "minecraft"));
    const rows = await db.select().from(stacks).where(eq(stacks.projectId, project.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe("local");
    expect(rows[0].managed).toBe(false);
    expect(rows[0].composeProject).toBe("minecraft-gc-server-rwptu6");
    // The compose file is a host path Home can't read → nothing adopted.
    expect(rows[0].composePath).toBeNull();

    // Adoption enqueues no deployment.
    const deploys = await db.select().from(deployments).where(eq(deployments.stackId, server.id));
    expect(deploys).toHaveLength(0);

    // And it drops out of the candidate list.
    const again = await detectMinecraftCandidates(docker, { db });
    expect(again.map((c) => c.key)).not.toContain("minecraft-gc-server-rwptu6");

    // It lists like any other server.
    const list = await listMinecraftServers(deps());
    expect(list).toHaveLength(1);
    expect(list[0].players.max).toBe(20);
  });

  it("adopts the recorded compose file when Home can read it (spec from the file)", async () => {
    const file = path.join(dir, "dokploy-app", "compose.yaml");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      [
        "services:",
        "  mc:",
        "    image: eclipse-temurin:25-jre",
        "    ports:",
        '      - "25566:25565"',
        "    environment:",
        '      TYPE: "PAPER"',
        '      VERSION: "1.21.1"',
        '      MEMORY: "4G"',
        '      MAX_PLAYERS: "12"',
        "    volumes:",
        "      - ./data:/data",
        "",
      ].join("\n"),
    );
    docker.upsertComposeProject(
      "mc-boys",
      [{ name: "mc", image: "eclipse-temurin:25-jre", ports: [{ target: 25565, published: 25566, protocol: "tcp" }] }],
      file,
    );
    const { server } = await adoptMinecraftServer({ key: "mc-boys" }, deps());
    const [stack] = await db.select().from(stacks).where(eq(stacks.id, server.id));
    expect(stack.composePath).toBe(path.resolve(file));
    expect(server.type).toBe("paper");
    expect(server.version).toBe("1.21.1");
    expect(server.port).toBe(25566);
    expect(server.memoryMb).toBe(4096);
    expect(server.players.max).toBe(12);
  });

  it("adopts a standalone container by name and acts on it directly", async () => {
    const gc = container({
      name: "gcminecraft",
      image: "eclipse-temurin:25-jre",
      ports: [{ privatePort: 25565, publicPort: 25565, type: "tcp" }],
    });
    const d = fakeDocker([gc]);
    const { server } = await adoptMinecraftServer({ key: "gcminecraft" }, { ...deps(), docker: d });
    const [stack] = await db.select().from(stacks).where(eq(stacks.id, server.id));
    expect(stack.source).toBe("local");
    expect(stack.composeProject).toBe("gcminecraft");
    expect(stack.composePath).toBeNull();
    expect(server.status).toBe("running");

    // Stop/start run as direct container actions — never compose, never removed.
    const down = await runMinecraftAction(server.id, "stop", { ...deps(), docker: d });
    expect(down.status).toBe("success");
    expect(down.summary).toContain("gcminecraft");
    expect(gc.state).toBe("exited");

    const up = await runMinecraftAction(server.id, "start", { ...deps(), docker: d });
    expect(gc.state).toBe("running");
    expect(up.status).toBe("success");

    // Console works through the name binding (demo mode → fixture output).
    const out = await sendMinecraftCommand(server.id, "list", { ...deps(), docker: d });
    expect(out).toMatch(/players online/);
  });

  it("degrades gracefully on an rcon-less image (non-demo)", async () => {
    const gc = container({ name: "gcminecraft", image: "eclipse-temurin:25-jre", ports: [{ privatePort: 25565, publicPort: 25565, type: "tcp" }] });
    const d = fakeDocker([gc], { mode: "docker" });
    const { server } = await adoptMinecraftServer({ key: "gcminecraft" }, { ...deps(), docker: d });
    // rcon-cli doesn't exist in the container → the exec error surfaces as output, not a crash.
    const out = await sendMinecraftCommand(server.id, "list", { ...deps(), docker: d });
    expect(out).toContain("executable file not found");
    const list = await listMinecraftServers({ ...deps(), docker: d });
    expect(list[0].players).toEqual({ online: 0, max: 20 });
  });

  it("marks a bedrock port adoption as bedrock and refuses the console", async () => {
    const be = container({ name: "kids-bedrock", image: "custom/bedrock:latest", ports: [{ privatePort: 19132, publicPort: 19132, type: "udp" }] });
    const d = fakeDocker([be]);
    const { server } = await adoptMinecraftServer({ key: "kids-bedrock" }, { ...deps(), docker: d });
    expect(server.edition).toBe("bedrock");
    expect(server.port).toBe(19132);
    await expect(sendMinecraftCommand(server.id, "list", { ...deps(), docker: d })).rejects.toMatchObject({
      status: 400,
      code: "bedrock_console",
    });
  });

  it("409s on re-adopt and on workloads owned by another project", async () => {
    docker.upsertComposeProject("mc-once", [{ name: "s", image: "itzg/minecraft-server" }], "/x/compose.yaml");
    await adoptMinecraftServer({ key: "mc-once" }, deps());
    await expect(adoptMinecraftServer({ key: "mc-once" }, deps())).rejects.toMatchObject({
      status: 409,
      code: "already_adopted",
    });

    docker.upsertComposeProject("mc-taken", [{ name: "s", image: "itzg/minecraft-server" }], "/x/compose.yaml");
    await seedProject("p-other", "mc-taken");
    await expect(adoptMinecraftServer({ key: "mc-taken" }, deps())).rejects.toMatchObject({
      status: 409,
      code: "stack_conflict",
    });
  });

  it("404s for unknown keys and for containers that aren't minecraft", async () => {
    await expect(adoptMinecraftServer({ key: "nope" }, deps())).rejects.toMatchObject({
      status: 404,
      code: "candidate_not_found",
    });
    // `media` is a real seeded compose group, but nothing about it is Minecraft.
    await expect(adoptMinecraftServer({ key: "media" }, deps())).rejects.toMatchObject({
      status: 404,
      code: "candidate_not_found",
    });
  });

  it("rejects unusable names and accepts a name override", async () => {
    docker.upsertComposeProject("mc", [{ name: "s", image: "itzg/minecraft-server" }], "/x/compose.yaml");
    await expect(adoptMinecraftServer({ key: "mc" }, deps())).rejects.toMatchObject({
      status: 400,
      field: "name",
      code: "invalid_name",
    });
    const { server } = await adoptMinecraftServer({ key: "mc", name: "Boys server" }, deps());
    expect(server.name).toBe("Boys server");
  });

  it("blocks a new server from stealing an adopted server's published port", async () => {
    docker.upsertComposeProject(
      "adopted-mc",
      [{ name: "s", image: "eclipse-temurin:25-jre", ports: [{ target: 25565, published: 25565, protocol: "tcp" }] }],
      "/x/compose.yaml",
    );
    await adoptMinecraftServer({ key: "adopted-mc" }, deps());
    await expect(createMinecraftServer({ ...JAVA, name: "steal-1" }, deps())).rejects.toMatchObject({
      status: 409,
      code: "port_in_use",
      field: "port",
    });
  });
});

describe("typeFromListing", () => {
  const listing = (base: string[], config: string[] = [], mods: string[] = []) => ({
    base: new Set(base),
    config: new Set(config),
    mods: new Set(mods),
  });

  it("detects paper from paper configs and .paper dir", async () => {
    const { typeFromListing } = await import("@/lib/minecraft/service");
    expect(typeFromListing(listing(["server.jar", "plugins", "config"], ["paper-global.yml"]))).toBe("paper");
    expect(typeFromListing(listing(["server.jar", ".paper", "plugins"]))).toBe("paper");
    expect(typeFromListing(listing(["server.jar", "paper.yml"]))).toBe("paper");
  });

  it("detects purpur before paper (purpur keeps paper configs)", async () => {
    const { typeFromListing } = await import("@/lib/minecraft/service");
    expect(typeFromListing(listing(["server.jar", "config"], ["paper-global.yml", "purpur-global.yml"]))).toBe("purpur");
    expect(typeFromListing(listing(["server.jar", "purpur.yml"]))).toBe("purpur");
  });

  it("detects fabric from launcher files, .fabric, or fabric mods", async () => {
    const { typeFromListing } = await import("@/lib/minecraft/service");
    expect(typeFromListing(listing(["server.jar", ".fabric", "mods"]))).toBe("fabric");
    expect(typeFromListing(listing(["server.jar", "fabric-server-launcher.properties"]))).toBe("fabric");
    expect(typeFromListing(listing(["server.jar", "mods"], [], ["fabric-api-0.97.jar"]))).toBe("fabric");
  });

  it("detects forge from fml.toml, forge jars, or the modern run.sh pair", async () => {
    const { typeFromListing } = await import("@/lib/minecraft/service");
    expect(typeFromListing(listing(["server.jar", "fml.toml", "mods"]))).toBe("forge");
    expect(typeFromListing(listing(["forge-1.20.1.jar", "mods"]))).toBe("forge");
    expect(typeFromListing(listing(["run.sh", "user_jvm_args.txt", "libraries"]))).toBe("forge");
  });

  it("returns null for vanilla and unrecognized layouts", async () => {
    const { typeFromListing } = await import("@/lib/minecraft/service");
    expect(typeFromListing(listing(["server.jar", "server.properties", "eula.txt", "logs", "world"]))).toBeNull();
    // spigot/bukkit have no enum — do not mislabel them as paper
    expect(typeFromListing(listing(["server.jar", "spigot.yml", "bukkit.yml", "plugins"]))).toBeNull();
  });
});
