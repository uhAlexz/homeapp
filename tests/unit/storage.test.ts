import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type Db } from "@/lib/db/client";
import { projects, stacks } from "@/lib/db/schema";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { toInspectInfo } from "@/lib/docker/real";
import type { ContainerInspectInfo, ContainerSummary, VolumeInfo } from "@/lib/docker/types";
import { buildProjectStorage, loadProjectStorage } from "@/lib/storage/service";

const container = (over: Partial<ContainerSummary> & { id: string; name: string }): ContainerSummary => ({
  image: "x",
  imageId: "sha256:x",
  state: "running",
  status: "Up",
  labels: {},
  createdAt: 0,
  ...over,
});

const volume = (name: string, size: number, refCount: number, project?: string): VolumeInfo => ({
  name,
  driver: "local",
  mountpoint: `/var/lib/docker/volumes/${name}/_data`,
  size,
  refCount,
  labels: project ? { "com.docker.compose.project": project } : {},
});

describe("toInspectInfo", () => {
  it("maps Mounts and HostConfig.Tmpfs", () => {
    const info = toInspectInfo({
      Id: "abc",
      Name: "/web",
      Mounts: [
        { Type: "volume", Name: "web_data", Source: "/var/lib/docker/volumes/web_data/_data", Destination: "/data", RW: true, Driver: "local" },
        { Type: "bind", Source: "/srv/media", Destination: "/media", RW: false },
        { Type: "npipe", Source: "\\\\.\\pipe\\docker_engine", Destination: "\\\\.\\pipe\\docker_engine", RW: true },
      ],
      HostConfig: { Tmpfs: { "/run": "rw,noexec", "/cache": "ro" } },
    });
    expect(info.id).toBe("abc");
    expect(info.name).toBe("web");
    expect(info.mounts).toEqual([
      { type: "volume", name: "web_data", source: "/var/lib/docker/volumes/web_data/_data", destination: "/data", readOnly: false, driver: "local" },
      { type: "bind", source: "/srv/media", destination: "/media", readOnly: true },
      { type: "other", source: "\\\\.\\pipe\\docker_engine", destination: "\\\\.\\pipe\\docker_engine", readOnly: false },
      { type: "tmpfs", source: "", destination: "/run", readOnly: false },
      { type: "tmpfs", source: "", destination: "/cache", readOnly: true },
    ]);
  });
});

describe("buildProjectStorage", () => {
  const stackList = [
    { id: "s1", name: "main", composeProject: "app" },
    { id: "s2", name: "db", composeProject: "app-db" },
  ];

  it("groups containers per stack, aggregates volumes, sharing and totals", () => {
    const containers = [
      container({ id: "c1", name: "web", composeProject: "app", composeService: "web" }),
      container({ id: "c2", name: "worker", composeProject: "app", composeService: "worker" }),
      container({ id: "c3", name: "postgres", composeProject: "app-db", composeService: "postgres" }),
      container({ id: "c4", name: "manual", state: "exited" }),
    ];
    const inspects = new Map<string, ContainerInspectInfo | Error>([
      ["c1", { id: "c1", name: "web", mounts: [
        { type: "volume", name: "app_data", source: "/v/app_data", destination: "/data", readOnly: false },
        { type: "bind", source: "/srv/config", destination: "/config", readOnly: true },
      ] }],
      ["c2", { id: "c2", name: "worker", mounts: [
        { type: "volume", name: "app_data", source: "/v/app_data", destination: "/data", readOnly: true },
        { type: "tmpfs", source: "", destination: "/tmp", readOnly: false },
      ] }],
      ["c3", { id: "c3", name: "postgres", mounts: [
        { type: "volume", name: "app-db_pg", source: "/v/app-db_pg", destination: "/var/lib/postgresql/data", readOnly: false },
      ] }],
      ["c4", new Error("No such container: c4")],
    ]);
    const dfVolumes = [
      volume("app_data", 5_000, 3, "app"), // one user outside the project
      volume("app-db_pg", -1, 1, "app-db"), // unknown size
      volume("app_cache", 200, 0, "app"), // declared, unused
      volume("other_vol", 999, 1, "other"), // not ours
    ];

    const out = buildProjectStorage({ stacks: stackList, containers, inspects, dfVolumes });

    expect(out.stacks.map((s) => [s.stackId, s.name, s.containers.map((c) => c.name)])).toEqual([
      ["s1", "main", ["web", "worker"]],
      ["s2", "db", ["postgres"]],
      [null, "Other containers", ["manual"]],
    ]);
    const web = out.stacks[0].containers[0];
    expect(web.mounts).toEqual([
      { type: "bind", name: null, source: "/srv/config", destination: "/config", mode: "ro" },
      { type: "volume", name: "app_data", source: "/v/app_data", destination: "/data", mode: "rw" },
    ]);
    expect(out.stacks[2].containers[0].error).toBe("No such container: c4");

    expect(out.volumes.map((v) => v.name)).toEqual(["app_cache", "app_data", "app-db_pg"]);
    const data = out.volumes.find((v) => v.name === "app_data")!;
    expect(data).toMatchObject({ stackId: "s1", containers: ["web", "worker"], size: 5_000, refCount: 3, sharedOutside: true, unused: false });
    expect(out.volumes.find((v) => v.name === "app_cache")).toMatchObject({ stackId: "s1", containers: [], unused: true, sharedOutside: false });
    expect(out.volumes.find((v) => v.name === "app-db_pg")).toMatchObject({ stackId: "s2", size: -1 });

    expect(out.totals).toEqual({ volumes: 3, bytes: 5_200, unknownSizes: 1, bindMounts: 1, tmpfsMounts: 1 });
    expect(out.sizesAvailable).toBe(true);
  });

  it("reports unknown sizes when docker df is unavailable", () => {
    const out = buildProjectStorage({
      stacks: stackList,
      containers: [container({ id: "c1", name: "web", composeProject: "app" })],
      inspects: new Map<string, ContainerInspectInfo | Error>([
        ["c1", { id: "c1", name: "web", mounts: [{ type: "volume", name: "app_data", source: "", destination: "/data", readOnly: false }] }],
      ]),
      dfVolumes: null,
    });
    expect(out.sizesAvailable).toBe(false);
    expect(out.volumes).toEqual([
      expect.objectContaining({ name: "app_data", size: -1, refCount: -1, sharedOutside: false, containers: ["web"] }),
    ]);
    expect(out.totals).toMatchObject({ volumes: 1, bytes: 0, unknownSizes: 1 });
    // Stacks without containers are still listed.
    expect(out.stacks[1]).toEqual({ stackId: "s2", name: "db", composeProject: "app-db", containers: [] });
  });
});

describe("mock inspectContainer + loadProjectStorage", () => {
  let db: Db;
  let dir: string;
  let docker: MockDockerClient;

  beforeEach(async () => {
    db = createTestDb();
    dir = mkdtempSync(path.join(tmpdir(), "home-storage-"));
    docker = createMockDocker({ dataDir: dir });
    const now = new Date();
    await db.insert(projects).values({ id: "p-media", name: "Media", slug: "media", kind: "compose", createdAt: now, updatedAt: now });
    await db.insert(stacks).values({
      id: "st-media",
      projectId: "p-media",
      name: "media",
      slug: "media",
      composeProject: "media",
      source: "local",
      composePath: null,
      managed: false,
      createdAt: now,
      updatedAt: now,
    });
  });

  it("falls back to seeded mounts when no compose file exists", async () => {
    const jf = await docker.inspectContainer("jellyfin");
    expect(jf.mounts).toEqual([
      { type: "bind", source: "/media", destination: "/media", readOnly: true },
      { type: "volume", name: "media_jellyfin_config", source: "/var/lib/docker/volumes/media_jellyfin_config/_data", destination: "/config", readOnly: false, driver: "local" },
    ]);
    const portainer = await docker.inspectContainer("portainer");
    expect(portainer.mounts.map((m) => [m.type, m.destination])).toEqual([
      ["bind", "/var/run/docker.sock"],
      ["volume", "/data"],
    ]);
    await expect(docker.inspectContainer("nope")).rejects.toThrow(/No such container/);
  });

  it("reads mounts from the container's compose file when present", async () => {
    mkdirSync(path.join(dir, "demo", "media"), { recursive: true });
    writeFileSync(
      path.join(dir, "demo", "media", "compose.yaml"),
      [
        "services:",
        "  jellyfin:",
        "    image: jellyfin/jellyfin:10.9.11",
        "    container_name: jellyfin",
        "    volumes:",
        "      - jellyfin_config:/config",
        "      - /srv/media:/media:ro",
        "      - ./cache:/cache",
        "      - type: tmpfs",
        "        target: /transcode",
        "volumes:",
        "  jellyfin_config:",
        "",
      ].join("\n"),
    );
    const jf = await docker.inspectContainer("c-jellyfin");
    expect(jf.mounts.map((m) => ({ type: m.type, name: m.name, source: m.source, destination: m.destination, readOnly: m.readOnly }))).toEqual([
      { type: "volume", name: "media_jellyfin_config", source: "/var/lib/docker/volumes/media_jellyfin_config/_data", destination: "/config", readOnly: false },
      { type: "bind", name: undefined, source: "/srv/media", destination: "/media", readOnly: true },
      { type: "bind", name: undefined, source: `${path.join(dir, "demo", "media").replace(/\\/g, "/")}/cache`, destination: "/cache", readOnly: false },
      { type: "tmpfs", name: undefined, source: "", destination: "/transcode", readOnly: false },
    ]);
  });

  it("loads the project's storage with volume sizes from docker df", async () => {
    const out = await loadProjectStorage("media", { db, docker });
    expect(out.docker.reachable).toBe(true);
    expect(out.stacks).toHaveLength(1);
    expect(out.stacks[0].containers.map((c) => c.name)).toEqual(["jellyfin", "prowlarr", "radarr", "sonarr"]);
    expect(out.volumes.map((v) => v.name)).toEqual([
      "media_jellyfin_config",
      "media_prowlarr_config",
      "media_radarr_config",
      "media_sonarr_config",
    ]);
    expect(out.volumes[0]).toMatchObject({ size: 1_840_000_000, containers: ["jellyfin"], refCount: 1, sharedOutside: false, stackId: "st-media" });
    expect(out.totals).toMatchObject({ volumes: 4, bytes: (1_840 + 46 + 198 + 212) * 1_000_000, unknownSizes: 0, bindMounts: 1 });
  });

  it("degrades to unknown sizes when df times out", async () => {
    const slow = Object.create(docker) as MockDockerClient;
    slow.diskUsage = () => new Promise<never>(() => undefined);
    const out = await loadProjectStorage("p-media", { db, docker: slow, dfTimeoutMs: 20 });
    expect(out.sizesAvailable).toBe(false);
    expect(out.volumes.every((v) => v.size === -1)).toBe(true);
  });
});
