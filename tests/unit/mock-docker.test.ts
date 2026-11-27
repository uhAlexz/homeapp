import path from "node:path";
import { describe, expect, it } from "vitest";
import { createMockDocker, getMockDocker } from "@/lib/docker/mock";
import { groupContainers } from "@/lib/projects/grouping";
import type { DockerClient, GroupStatus } from "@/lib/docker/types";

async function statuses(docker: DockerClient): Promise<Record<string, GroupStatus>> {
  const groups = groupContainers({ containers: await docker.listContainers(), stats: {}, projects: [], assignments: [] });
  return Object.fromEntries(groups.map((g) => [g.key, g.status]));
}

describe("MockDockerClient", () => {
  it("seeds a realistic homelab", async () => {
    const docker = createMockDocker({ dataDir: "/srv/home-data" });
    expect(docker.mode).toBe("demo");
    expect(await docker.ping()).toBe(true);
    const list = await docker.listContainers();
    expect(list).toHaveLength(19);
    const jf = list.find((c) => c.id === "c-jellyfin")!;
    expect(jf).toMatchObject({ name: "jellyfin", state: "running", composeProject: "media", composeService: "jellyfin" });
    expect(jf.composeConfigFiles).toBe(path.resolve("/srv/home-data", "demo", "media", "compose.yaml"));
    expect(jf.labels["com.docker.compose.project.config_files"]).toBe(jf.composeConfigFiles);
    expect(jf.status).toMatch(/^Up 3 hours$/);
    expect(list.find((c) => c.name === "homeassistant")).toMatchObject({ health: "healthy" });
    expect(list.find((c) => c.name === "immich-machine-learning")!.status).toMatch(/^Exited \(137\) /);
    expect(list.find((c) => c.name === "hello-world")).toMatchObject({ state: "created", status: "Created" });
    expect(list.find((c) => c.name === "portainer")!.composeProject).toBeUndefined();

    expect(await statuses(docker)).toEqual({
      "auto:home-assistant": "running",
      "auto:immich": "partial",
      "auto:media": "running",
      "auto:monitoring": "degraded",
      "auto:old-nextcloud": "stopped",
      ungrouped: "partial",
    });
  });

  it("start/stop/restart change state and grouping status", async () => {
    const docker = createMockDocker();
    await docker.stop("c-jellyfin");
    const jf = (await docker.listContainers()).find((c) => c.id === "c-jellyfin")!;
    expect(jf.state).toBe("exited");
    expect(jf.status).toMatch(/^Exited \(0\) Less than a second ago$/);
    await docker.start("c-immich-machine-learning");
    await docker.restart("c-prometheus");
    await Promise.all(["c-nextcloud", "c-nextcloud-db"].map((id) => docker.start(id)));
    const s = await statuses(docker);
    expect(s["auto:media"]).toBe("partial");
    expect(s["auto:immich"]).toBe("running");
    expect(s["auto:monitoring"]).toBe("running");
    expect(s["auto:old-nextcloud"]).toBe("running");
    await Promise.all(["c-jellyfin", "c-sonarr", "c-radarr", "c-prowlarr"].map((id) => docker.stop(id)));
    expect((await statuses(docker))["auto:media"]).toBe("stopped");
  });

  it("reports stats only for running containers", async () => {
    const docker = createMockDocker();
    const s = await docker.getStats("c-jellyfin");
    expect(s).not.toBeNull();
    expect(s!.cpuPercent).toBeGreaterThan(0);
    expect(s!.memBytes).toBeGreaterThan(100 * 1024 * 1024);
    expect(s!.memLimitBytes).toBe(16 * 1024 ** 3);
    expect(await docker.getStats("c-nextcloud")).toBeNull();
    expect(await docker.getStats("c-prometheus")).toBeNull();
    await expect(docker.getStats("c-nope")).rejects.toThrow(/No such container/);
  });

  it("returns tail log lines with timestamps", async () => {
    const docker = createMockDocker();
    const lines = await docker.logs("c-immich-server", { tail: 40 });
    expect(lines).toHaveLength(40);
    for (const l of lines) expect(new Date(l.ts).toISOString()).toBe(l.ts);
    expect(lines.some((l) => l.stream === "stderr")).toBe(true);
    expect(lines.map((l) => l.ts)).toEqual([...lines.map((l) => l.ts)].sort());
    const since = Math.floor(Date.parse(lines[35].ts) / 1000);
    expect((await docker.logs("c-immich-server", { tail: 40, since })).length).toBeLessThanOrEqual(5);
    expect(await docker.logs("c-hello-world", { tail: 10 })).toEqual([]);
    await expect(docker.logs("nope", { tail: 5 })).rejects.toThrow(/No such container/);
  });

  it("guards and applies removals", async () => {
    const docker = createMockDocker();
    const du = await docker.diskUsage();
    expect(du.containers.every((c) => typeof c.sizeRw === "number")).toBe(true);
    expect(du.images.filter((i) => i.repoTags.length === 0)).toHaveLength(3);
    expect(du.volumes.filter((v) => v.refCount === 0).map((v) => v.name).sort()).toHaveLength(3);
    expect(du.volumes.find((v) => v.name === "old-nextcloud_html")!.refCount).toBe(1);

    await expect(docker.removeContainer("c-jellyfin")).rejects.toThrow();
    const jfImage = du.containers.find((c) => c.id === "c-jellyfin")!.imageId;
    await expect(docker.removeImage(jfImage)).rejects.toThrow(/conflict/);
    await expect(docker.removeVolume("old-nextcloud_html")).rejects.toThrow(/in use/);

    await docker.removeContainer("c-nextcloud");
    await docker.removeVolume("old-nextcloud_html");
    const ncImage = du.containers.find((c) => c.id === "c-nextcloud")!.imageId;
    await docker.removeImage(ncImage);
    await docker.removeImage("postgres:14");
    const after = await docker.diskUsage();
    expect(after.containers.some((c) => c.id === "c-nextcloud")).toBe(false);
    expect(after.volumes.some((v) => v.name === "old-nextcloud_html")).toBe(false);
    expect(after.images.some((i) => i.id === ncImage || i.repoTags.includes("postgres:14"))).toBe(false);

    const inUse = du.buildCache.find((b) => b.inUse)!;
    const free = du.buildCache.filter((b) => !b.inUse);
    const { reclaimedBytes } = await docker.pruneBuildCache([inUse.id, ...free.map((b) => b.id), "unknown"]);
    expect(reclaimedBytes).toBe(free.reduce((a, b) => a + b.size, 0));
    expect((await docker.diskUsage()).buildCache.map((b) => b.id)).toEqual(du.buildCache.filter((b) => b.inUse).map((b) => b.id));
  });

  it("getMockDocker is a singleton and createMockDocker is fresh", async () => {
    expect(getMockDocker()).toBe(getMockDocker());
    const a = createMockDocker();
    await a.stop("c-jellyfin");
    const b = createMockDocker();
    expect((await b.listContainers()).find((c) => c.id === "c-jellyfin")!.state).toBe("running");
  });
});
