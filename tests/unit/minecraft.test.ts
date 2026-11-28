import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MockComposeRunner } from "@/lib/compose/mock";
import { parseCompose } from "@/lib/compose/parse";
import { createTestDb, type Db } from "@/lib/db/client";
import { projects, stacks } from "@/lib/db/schema";
import { resetDeployEngineForTests, waitForDeployment } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { buildMinecraftCompose } from "@/lib/minecraft/compose";
import {
  cleanMinecraftCommand,
  createMinecraftServer,
  getMinecraftServer,
  listMinecraftPlayers,
  listMinecraftServers,
  parsePlayerList,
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
  process.env.HOME_DATA_DIR = mkdtempSync(path.join(tmpdir(), "home-mc-env-"));
});
afterAll(() => {
  if (savedDir === undefined) delete process.env.HOME_DATA_DIR;
  else process.env.HOME_DATA_DIR = savedDir;
});

beforeEach(() => {
  resetDeployEngineForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-mc-dir-"));
  docker = createMockDocker({ dataDir: dir });
  runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
});

const deps = () => ({ db, dataDir: dir, docker, runner });

const JAVA: CreateServerInput = {
  name: "survival-1",
  edition: "java",
  type: "paper",
  version: "latest",
  eula: true,
};

const BEDROCK: CreateServerInput = {
  name: "bedrock-1",
  edition: "bedrock",
  type: "bedrock",
  version: "latest",
  eula: true,
};

describe("buildMinecraftCompose", () => {
  it("generates a valid Java compose with type, version, memory and rcon", () => {
    const y = buildMinecraftCompose({ ...JAVA, version: "1.21.1", port: 25566, memoryMb: 3072, maxPlayers: 20 });
    expect(y).toContain("itzg/minecraft-server:latest");
    expect(y).toContain('EULA: "TRUE"');
    expect(y).toContain('TYPE: "PAPER"');
    expect(y).toContain('VERSION: "1.21.1"');
    expect(y).toContain('MEMORY: "3072M"');
    expect(y).toContain('MAX_PLAYERS: "20"');
    expect(y).toContain('ENABLE_RCON: "true"');
    expect(y).toContain("RCON_PASSWORD: ${RCON_PASSWORD}");
    expect(y).toContain('"25566:25565"');
    const parsed = parseCompose(y);
    expect(parsed.ok).toBe(true);
  });

  it("omits VERSION for latest", () => {
    const y = buildMinecraftCompose(JAVA);
    expect(y).not.toContain("VERSION:");
  });

  it("generates a Bedrock compose on UDP with EULA + VERSION only", () => {
    const y = buildMinecraftCompose({ ...BEDROCK, version: "1.21.44.01" });
    expect(y).toContain("itzg/minecraft-bedrock-server:latest");
    expect(y).toContain('"19132:19132/udp"');
    expect(y).toContain('EULA: "TRUE"');
    expect(y).toContain('VERSION: "1.21.44.01"');
    expect(y).not.toContain("TYPE:");
    expect(y).not.toContain("MEMORY:");
    expect(y).not.toContain("RCON");
    expect(parseCompose(y).ok).toBe(true);
  });
});

describe("createMinecraftServer", () => {
  it("creates the Minecraft project, an inline stack and deploys it", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    expect(server.name).toBe("survival-1");
    expect(server.edition).toBe("java");
    expect(server.type).toBe("paper");
    expect(server.port).toBe(25565);

    const [project] = await db.select().from(projects).where(eq(projects.slug, "minecraft"));
    expect(project.name).toBe("Minecraft");
    const stackRows = await db.select().from(stacks).where(eq(stacks.projectId, project.id));
    expect(stackRows).toHaveLength(1);
    expect(stackRows[0].source).toBe("inline");
    expect(stackRows[0].managed).toBe(true);
    expect(stackRows[0].id).toBe(server.id);

    // The generated RCON password lives in the stack's .env, never in the compose file.
    const env = readFileSync(path.join(path.dirname(stackRows[0].composePath!), ".env"), "utf8");
    expect(env).toMatch(/^RCON_PASSWORD=[0-9a-f]{32}$/m);
    expect(readFileSync(stackRows[0].composePath!, "utf8")).toContain("${RCON_PASSWORD}");

    const done = await waitForDeployment(deployment.id);
    expect(done.status).toBe("success");
    expect(done.trigger).toBe("create");
    const containers = await docker.listContainers();
    expect(containers.some((c) => c.composeProject === stackRows[0].composeProject)).toBe(true);
  });

  it("reuses the existing Minecraft project for the second server", async () => {
    await createMinecraftServer(JAVA, deps());
    const second = await createMinecraftServer({ ...JAVA, name: "creative-1", port: 25566 }, deps());
    const [project] = await db.select().from(projects).where(eq(projects.slug, "minecraft"));
    const stackRows = await db.select().from(stacks).where(eq(stacks.projectId, project.id));
    expect(stackRows).toHaveLength(2);
    expect(second.server.port).toBe(25566);
  });

  it("rejects bad names, missing EULA, bad ports and java/bedrock mismatches", async () => {
    await expect(createMinecraftServer({ ...JAVA, name: "ab" }, deps())).rejects.toMatchObject({ status: 400, field: "name" });
    await expect(createMinecraftServer({ ...JAVA, name: "bad name!!" }, deps())).rejects.toMatchObject({ status: 400, field: "name" });
    await expect(createMinecraftServer({ ...JAVA, name: "-leading-dash" }, deps())).rejects.toMatchObject({ status: 400, field: "name" });
    // Surrounding whitespace is trimmed, not rejected.
    await expect(createMinecraftServer({ ...JAVA, name: "  padded  " }, deps())).resolves.toMatchObject({ server: { name: "padded" } });
    await expect(createMinecraftServer({ ...JAVA, eula: false } as never, deps())).rejects.toMatchObject({ status: 400, field: "eula" });
    await expect(createMinecraftServer({ ...JAVA, port: 80 }, deps())).rejects.toMatchObject({ status: 400, field: "port" });
    await expect(createMinecraftServer({ ...JAVA, port: 99999 }, deps())).rejects.toMatchObject({ status: 400, field: "port" });
    await expect(createMinecraftServer({ ...JAVA, type: "bedrock" }, deps())).rejects.toMatchObject({ status: 400, field: "type" });
    await expect(createMinecraftServer({ ...JAVA, version: "no spaces allowed" }, deps())).rejects.toMatchObject({ status: 400, field: "version" });
    await expect(createMinecraftServer({ ...JAVA, memoryMb: 128 }, deps())).rejects.toMatchObject({ status: 400, field: "memoryMb" });
  });

  it("rejects a port already used by another Minecraft server", async () => {
    await createMinecraftServer(JAVA, deps());
    await expect(createMinecraftServer({ ...JAVA, name: "other-1" }, deps())).rejects.toMatchObject({
      status: 409,
      field: "port",
      code: "port_in_use",
    });
    // A different port still works.
    await expect(createMinecraftServer({ ...JAVA, name: "other-1", port: 25566 }, deps())).resolves.toMatchObject({
      server: { port: 25566 },
    });
  });
});

describe("listMinecraftServers / actions", () => {
  it("maps container state to server status through start/stop/restart", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);

    let listed = await listMinecraftServers(deps());
    expect(listed).toHaveLength(1);
    expect(listed[0].status).toBe("running");
    expect(listed[0].containerId).toBeTruthy();
    expect(listed[0].players.max).toBe(20);

    const down = await runMinecraftAction(server.id, "stop", deps());
    await waitForDeployment(down.id);
    listed = await listMinecraftServers(deps());
    expect(listed[0].status).toBe("stopped");
    expect(listed[0].players.online).toBe(0);

    const up = await runMinecraftAction(server.id, "start", deps());
    await waitForDeployment(up.id);
    listed = await listMinecraftServers(deps());
    expect(listed[0].status).toBe("running");

    const restart = await runMinecraftAction(server.id, "restart", deps());
    await waitForDeployment(restart.id);
    listed = await listMinecraftServers(deps());
    expect(listed[0].status).toBe("running");
  });

  it("only lists stacks of the Minecraft project", async () => {
    await db
      .insert(projects)
      .values({ id: "p-other", name: "Other", slug: "other", kind: "folder", createdAt: new Date(), updatedAt: new Date() });
    await db.insert(stacks).values({
      id: "s-other",
      projectId: "p-other",
      name: "Not MC",
      slug: "not-mc",
      composeProject: "other",
      source: "inline",
      managed: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(await listMinecraftServers(deps())).toHaveLength(0);
    await expect(getMinecraftServer("s-other", deps())).rejects.toMatchObject({ status: 404 });
    await expect(runMinecraftAction("s-other", "start", deps())).rejects.toMatchObject({ status: 404 });
  });
});

describe("sendMinecraftCommand", () => {
  it("strips a leading slash, returns demo output and audits nothing weird", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);

    const list = await sendMinecraftCommand(server.id, "/list", deps());
    expect(list).toMatch(/players online/);

    const say = await sendMinecraftCommand(server.id, "say hello there", deps());
    expect(say).toBe("[Server] hello there");

    const help = await sendMinecraftCommand(server.id, "help", deps());
    expect(help).toContain("list");
  });

  it("rejects injection attempts and oversized input", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);

    await expect(sendMinecraftCommand(server.id, "say hi; stop", deps())).rejects.toMatchObject({ status: 400, field: "command" });
    await expect(sendMinecraftCommand(server.id, "say hi\nstop", deps())).rejects.toMatchObject({ status: 400, field: "command" });
    await expect(sendMinecraftCommand(server.id, "say hi\r\nstop", deps())).rejects.toMatchObject({ status: 400, field: "command" });
    await expect(sendMinecraftCommand(server.id, "say `rm -rf /`", deps())).rejects.toMatchObject({ status: 400, field: "command" });
    await expect(sendMinecraftCommand(server.id, "say hi\\stop", deps())).rejects.toMatchObject({ status: 400, field: "command" });
    await expect(sendMinecraftCommand(server.id, "x".repeat(121), deps())).rejects.toMatchObject({ status: 400, field: "command" });
    await expect(sendMinecraftCommand(server.id, "   ", deps())).rejects.toMatchObject({ status: 400, field: "command" });
  });

  it("409s when the server is stopped and 400s on Bedrock", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    const down = await runMinecraftAction(server.id, "stop", deps());
    await Promise.all([waitForDeployment(down.id), waitForDeployment(deployment.id)]);
    await expect(sendMinecraftCommand(server.id, "list", deps())).rejects.toMatchObject({ status: 409 });

    const bedrock = await createMinecraftServer({ ...BEDROCK, port: 19133 }, deps());
    await waitForDeployment(bedrock.deployment.id);
    await expect(sendMinecraftCommand(bedrock.server.id, "list", deps())).rejects.toMatchObject({ status: 400 });

    await expect(sendMinecraftCommand("nope", "list", deps())).rejects.toMatchObject({ status: 404 });
  });

  it("`stop` in demo mode actually stops the container", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);
    const out = await sendMinecraftCommand(server.id, "stop", deps());
    expect(out).toBe("Stopping the server");
    const listed = await listMinecraftServers(deps());
    expect(listed[0].status).toBe("stopped");
  });
});

describe("listMinecraftPlayers", () => {
  it("returns fixture players for a running Java server, empty otherwise", async () => {
    const { server, deployment } = await createMinecraftServer(JAVA, deps());
    await waitForDeployment(deployment.id);
    const players = await listMinecraftPlayers(server.id, deps());
    expect(Array.isArray(players)).toBe(true);
    for (const p of players) {
      expect(p.online).toBe(true);
      expect(typeof p.name).toBe("string");
    }

    const bedrock = await createMinecraftServer({ ...BEDROCK, port: 19133 }, deps());
    await waitForDeployment(bedrock.deployment.id);
    // Demo mode still reports fixture players for Bedrock.
    expect(Array.isArray(await listMinecraftPlayers(bedrock.server.id, deps()))).toBe(true);
  });
});

describe("helpers", () => {
  it("cleanMinecraftCommand strips slashes and rejects multi-command input", () => {
    expect(cleanMinecraftCommand("/list")).toBe("list");
    expect(cleanMinecraftCommand("//say hi")).toBe("say hi");
    expect(cleanMinecraftCommand("  say hi  ")).toBe("say hi");
    expect(() => cleanMinecraftCommand("/")).toThrow();
    expect(() => cleanMinecraftCommand("")).toThrow();
  });

  it("parsePlayerList reads the rcon `list` output", () => {
    expect(parsePlayerList("There are 2 of a max of 20 players online: alex, sam")).toEqual({
      online: 2,
      max: 20,
      names: ["alex", "sam"],
    });
    expect(parsePlayerList("There are 0 of a max of 20 players online")).toEqual({ online: 0, max: 20, names: [] });
    expect(parsePlayerList("unrelated output")).toBeNull();
  });
});
