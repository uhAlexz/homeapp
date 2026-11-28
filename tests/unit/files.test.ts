import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type Db } from "@/lib/db/client";
import { projects, type Stack } from "@/lib/db/schema";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import type { DockerClient, EphemeralRunSpec } from "@/lib/docker/types";
import {
  deleteEntry,
  listFiles,
  makeDirectory,
  MAX_READ_BYTES,
  readFile,
  resetFileFixturesForTests,
  saveUploads,
  writeFile,
  type FilesDeps,
} from "@/lib/files/service";
import { createStack } from "@/lib/stacks/service";

const COMPOSE = "services:\n  app:\n    image: nginx\n";

describe("files service (managed stack, host fs)", () => {
  let db: Db;
  let dir: string;
  let docker: MockDockerClient;
  let deps: FilesDeps;
  let stack: Stack;
  let stackDir: string;

  beforeEach(async () => {
    resetFileFixturesForTests();
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-files-"));
    docker = createMockDocker({ dataDir: dir });
    deps = { db, docker, dataDir: dir, backupDir: path.join(dir, "backups") };
    const now = new Date();
    await db.insert(projects).values({ id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now });
    stack = await createStack("p", { source: "inline", compose: COMPOSE }, { db, dataDir: dir, docker });
    stackDir = path.join(dir, "projects", "p", stack.slug);
  });

  it("lists dirs first, then files, with sizes and mtimes", async () => {
    await makeDirectory({ stack: stack.id }, "", "zdir", deps);
    await writeFile({ stack: stack.id }, "aaa.txt", "hi", deps);
    const res = await listFiles({ stack: stack.id }, "", deps);
    const names = res.entries.map((e) => e.name);
    expect(res.path).toBe("");
    expect(res.target).toMatchObject({ kind: "managed", name: stack.name });
    expect(names).toContain("zdir");
    expect(names).toContain("compose.yaml");
    expect(names).toContain(".env");
    expect(names).toContain("aaa.txt");
    // dirs before files
    const firstFile = res.entries.findIndex((e) => e.type === "file");
    expect(firstFile).toBeGreaterThan(-1);
    expect(res.entries.slice(0, firstFile).every((e) => e.type === "dir")).toBe(true);
    const compose = res.entries.find((e) => e.name === "compose.yaml")!;
    expect(compose.bytes).toBe(Buffer.byteLength(COMPOSE));
    expect(() => new Date(compose.mtime).toISOString()).not.toThrow();
  });

  it("reads a file", async () => {
    const res = await readFile({ stack: stack.id }, "compose.yaml", deps);
    expect(res.content).toBe(COMPOSE);
    expect(res.bytes).toBe(Buffer.byteLength(COMPOSE));
    expect(res.truncated).toBe(false);
  });

  it("writes files with mkdir -p semantics and reads them back", async () => {
    await writeFile({ stack: stack.id }, "conf/app.json", '{"a":1}', deps);
    expect(existsSync(path.join(stackDir, "conf", "app.json"))).toBe(true);
    const res = await readFile({ stack: stack.id }, "conf/app.json", deps);
    expect(res.content).toBe('{"a":1}');
  });

  it("creates folders (also nested)", async () => {
    await makeDirectory({ stack: stack.id }, "", "newdir", deps);
    await makeDirectory({ stack: stack.id }, "newdir", "sub", deps);
    expect(existsSync(path.join(stackDir, "newdir", "sub"))).toBe(true);
    const res = await listFiles({ stack: stack.id }, "newdir", deps);
    expect(res.entries.map((e) => e.name)).toEqual(["sub"]);
    await expect(makeDirectory({ stack: stack.id }, "", "a/b", deps)).rejects.toMatchObject({ status: 400 });
  });

  it("deletes files, empty dirs, and non-empty dirs only recursively", async () => {
    await writeFile({ stack: stack.id }, "tmp/x.txt", "x", deps);
    await writeFile({ stack: stack.id }, "tmp/keep.txt", "keep", deps);
    await makeDirectory({ stack: stack.id }, "", "empty", deps);
    await deleteEntry({ stack: stack.id }, "tmp/x.txt", {}, deps);
    expect(existsSync(path.join(stackDir, "tmp", "x.txt"))).toBe(false);
    await deleteEntry({ stack: stack.id }, "empty", {}, deps);
    expect(existsSync(path.join(stackDir, "empty"))).toBe(false);
    await expect(deleteEntry({ stack: stack.id }, "tmp", {}, deps)).rejects.toMatchObject({
      status: 409,
      code: "not_empty",
    });
    await deleteEntry({ stack: stack.id }, "tmp", { recursive: true }, deps);
    expect(existsSync(path.join(stackDir, "tmp"))).toBe(false);
  });

  it("saves multipart uploads into a directory", async () => {
    const res = await saveUploads(
      { stack: stack.id },
      "up",
      [
        { name: "a.bin", data: Buffer.from([1, 2, 3]) },
        { name: "b.bin", data: Buffer.from("hello", "utf8") },
      ],
      deps,
    );
    expect(res.files).toEqual(["up/a.bin", "up/b.bin"]);
    expect(existsSync(path.join(stackDir, "up", "a.bin"))).toBe(true);
    const r = await readFile({ stack: stack.id }, "up/b.bin", deps);
    expect(r.content).toBe("hello");
  });

  it("rejects path traversal on every operation", async () => {
    const bad = ["..", "../..", "/etc", "a/../../b", "a\0b", "C:\\windows\\system32"];
    for (const p of bad) {
      await expect(listFiles({ stack: stack.id }, p, deps)).rejects.toMatchObject({ status: 400, code: "invalid_path" });
      await expect(readFile({ stack: stack.id }, p, deps)).rejects.toMatchObject({ status: 400 });
      await expect(writeFile({ stack: stack.id }, p, "x", deps)).rejects.toMatchObject({ status: 400 });
      await expect(deleteEntry({ stack: stack.id }, p, {}, deps)).rejects.toMatchObject({ status: 400 });
      await expect(
        saveUploads({ stack: stack.id }, p, [{ name: "x.txt", data: Buffer.from("x") }], deps),
      ).rejects.toMatchObject({ status: 400 });
    }
  });

  it("caps reads at 256 kB and reports the real size", async () => {
    const big = "x".repeat(MAX_READ_BYTES + 10_000);
    await writeFile({ stack: stack.id }, "big.txt", big, deps);
    const res = await readFile({ stack: stack.id }, "big.txt", deps);
    expect(res.truncated).toBe(true);
    expect(res.bytes).toBe(big.length);
    expect(res.content.length).toBe(MAX_READ_BYTES);
  });

  it("404s on missing entries", async () => {
    await expect(listFiles({ stack: stack.id }, "nope", deps)).rejects.toMatchObject({ status: 404 });
    await expect(readFile({ stack: stack.id }, "nope.txt", deps)).rejects.toMatchObject({ status: 404 });
    await expect(deleteEntry({ stack: stack.id }, "nope.txt", {}, deps)).rejects.toMatchObject({ status: 404 });
  });
});

describe("files service (local stack + volume via injectable docker helper)", () => {
  let db: Db;
  let dir: string;
  let deps: FilesDeps;
  let localStack: Stack;
  let extDir: string;
  let calls: EphemeralRunSpec[];

  const fakeDocker = (): DockerClient =>
    ({
      mode: "docker",
      runEphemeral: async (spec: EphemeralRunSpec) => {
        calls.push(spec);
        const op = spec.env?.HOME_OP;
        const target = spec.env?.HOME_TARGET ?? "";
        if (op === "ls") {
          if (target === "/mnt/gone") return { exitCode: 3, output: "HOME_ERR:missing\n" };
          return {
            exitCode: 0,
            output: "directory|4096|1700000000|conf\nregular file|11|1700000001|compose.yaml\n",
          };
        }
        if (op === "read") {
          return { exitCode: 0, output: `HOME_SIZE:5\n${Buffer.from("hello").toString("base64")}\n` };
        }
        if (op === "rm" && target === "/mnt/missing.txt") return { exitCode: 3, output: "HOME_ERR:missing\n" };
        return { exitCode: 0, output: "" };
      },
    }) as unknown as DockerClient;

  beforeEach(async () => {
    resetFileFixturesForTests();
    calls = [];
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-files-ext-"));
    deps = { db, docker: fakeDocker(), dataDir: dir, backupDir: path.join(dir, "backups") };
    const now = new Date();
    await db.insert(projects).values({ id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now });
    extDir = path.join(dir, "ext");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(path.join(extDir, "compose.yaml"), COMPOSE);
    localStack = await createStack(
      "p",
      { source: "local", composePath: path.join(extDir, "compose.yaml") },
      { db, dataDir: dir, docker: createMockDocker({ dataDir: dir }) },
    );
  });

  it("lists a local stack through the helper (bind-mounted compose dir)", async () => {
    const res = await listFiles({ stack: localStack.id }, "", deps);
    expect(res.target.kind).toBe("local");
    expect(res.entries.map((e) => [e.name, e.type])).toEqual([
      ["conf", "dir"],
      ["compose.yaml", "file"],
    ]);
    const spec = calls[0];
    expect(spec.image).toContain("alpine");
    expect(spec.mounts?.[0]).toMatchObject({ source: extDir, target: "/mnt", type: "bind", readOnly: true });
    expect(spec.env?.HOME_TARGET).toBe("/mnt");
  });

  it("reads through the helper (dd+base64 chunks) and reports size", async () => {
    const res = await readFile({ stack: localStack.id }, "compose.yaml", deps);
    expect(res.content).toBe("hello");
    expect(res.bytes).toBe(5);
    expect(res.truncated).toBe(false);
  });

  it("writes through the helper via the shared staging mount", async () => {
    await writeFile({ stack: localStack.id }, "conf/app.json", "{}", deps);
    const spec = calls.find((c) => c.env?.HOME_OP === "write")!;
    expect(spec.mounts?.[0]).toMatchObject({ source: extDir, target: "/mnt", type: "bind" });
    expect(spec.mounts?.[1]).toMatchObject({ target: "/staging", readOnly: true });
    expect(spec.cmd.join(" ")).toContain("cp");
    expect(spec.env!.HOME_STAGE).toMatch(/^\/staging\//);
    // The staged file is cleaned up from the host staging dir afterwards.
    expect(readdirSync(path.join(dir, "backups", ".staging"))).toHaveLength(0);
  });

  it("maps HOME_ERR markers to service errors", async () => {
    await expect(listFiles({ stack: localStack.id }, "gone", deps)).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
    await expect(deleteEntry({ stack: localStack.id }, "missing.txt", {}, deps)).rejects.toMatchObject({ status: 404 });
  });

  it("mounts declared compose volumes under /mnt/volumes/<basename> for adopted stacks", async () => {
    const srvCompose = [
      "services:",
      "  server:",
      "    image: eclipse-temurin:21-jre",
      "    volumes:",
      "      - /srv/mc:/home/container",
      "      - mcdata:/data",
      "      - ./relcfg:/cfg",
      "volumes:",
      "  mcdata:",
    ].join("\n");
    writeFileSync(path.join(extDir, "compose.yaml"), srvCompose);
    await listFiles({ stack: localStack.id }, "", deps);
    const mounts = calls[0].mounts ?? [];
    expect(mounts[0]).toMatchObject({ source: extDir, target: "/mnt", readOnly: true });
    expect(mounts).toContainEqual(
      expect.objectContaining({ source: "/srv/mc", target: "/volumes/container", type: "bind", readOnly: true }),
    );
    expect(mounts).toContainEqual(
      expect.objectContaining({
        source: `${localStack.composeProject}_mcdata`,
        target: "/volumes/data",
        type: "volume",
      }),
    );
    // Relative binds resolve against the compose file's folder.
    expect(mounts).toContainEqual(
      expect.objectContaining({ source: path.join(extDir, "relcfg"), target: "/volumes/cfg", type: "bind" }),
    );
    // `volumes/<seg>` paths map to the top-level mounts, not under /mnt.
    calls.length = 0;
    await listFiles({ stack: localStack.id }, "volumes/data", deps);
    expect(calls[0].env?.HOME_TARGET).toBe("/volumes/data");
  });

  it("mounts a named volume at /mnt for volume=<name>", async () => {
    const res = await listFiles({ volume: "appdata" }, "", deps);
    expect(res.target).toMatchObject({ kind: "volume", name: "appdata" });
    expect(calls[0].mounts?.[0]).toMatchObject({ source: "appdata", target: "/mnt", type: "volume", readOnly: true });
  });
});

describe("files service (demo fixtures)", () => {
  let db: Db;
  let dir: string;
  let docker: MockDockerClient;
  let deps: FilesDeps;

  beforeEach(async () => {
    resetFileFixturesForTests();
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-files-demo-"));
    docker = createMockDocker({ dataDir: dir }); // mode "demo"
    deps = { db, docker, dataDir: dir, backupDir: path.join(dir, "backups") };
    const now = new Date();
    await db.insert(projects).values({ id: "p", name: "P", slug: "p", kind: "folder", createdAt: now, updatedAt: now });
  });

  it("serves fixture entries for volumes in demo mode", async () => {
    const res = await listFiles({ volume: "appdata" }, "", deps);
    expect(res.entries.map((e) => e.name)).toContain("server.properties");
    expect(res.entries[0].type).toBe("dir");
    const r = await readFile({ volume: "appdata" }, "server.properties", deps);
    expect(r.content).toContain("Demo");
  });

  it("keeps fixture writes in memory so demo stays consistent", async () => {
    await writeFile({ volume: "appdata" }, "new/note.txt", "hi", deps);
    const res = await listFiles({ volume: "appdata" }, "new", deps);
    expect(res.entries.map((e) => e.name)).toEqual(["note.txt"]);
    await deleteEntry({ volume: "appdata" }, "new", { recursive: true }, deps);
    const after = await listFiles({ volume: "appdata" }, "", deps);
    expect(after.entries.map((e) => e.name)).not.toContain("new");
  });
});
