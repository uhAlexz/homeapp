import { describe, expect, it } from "vitest";
import { executeCleanup } from "@/lib/debloat/execute";
import { planDebloat, sumBytes } from "@/lib/debloat/plan";
import { createMockDocker } from "@/lib/docker/mock";
import type { DebloatItem } from "@/lib/docker/types";

describe("executeCleanup", () => {
  it("removes planned items, collects failures and the fresh plan reflects it", async () => {
    const docker = createMockDocker({ dataDir: "/tmp/home-test" });
    const before = planDebloat(await docker.diskUsage());
    const good = (["danglingImages", "unusedImages", "orphanedVolumes", "buildCache"] as const).flatMap(
      (cat) => before.categories[cat].items,
    );
    expect(good.length).toBe(3 + 3 + 3 + 4);

    const jellyfin = (await docker.listContainers()).find((c) => c.name === "jellyfin")!;
    const bad: DebloatItem[] = [
      { id: jellyfin.imageId, category: "unusedImages", label: "jellyfin", detail: "", bytes: 999 },
      { id: "media_jellyfin_config", category: "orphanedVolumes", label: "v", detail: "", bytes: 999 },
      { id: "c-jellyfin", category: "exitedContainers", label: "jellyfin", detail: "", bytes: 999 },
      { id: "c-missing", category: "exitedContainers", label: "missing", detail: "", bytes: 999 },
    ];

    const result = await executeCleanup(docker, [...bad, ...good]);
    expect(result.failed).toBe(4);
    expect(result.reclaimedBytes).toBe(sumBytes(good));
    const errors = result.results.filter((r) => !r.ok).map((r) => r.error);
    expect(errors.some((e) => /conflict/.test(e ?? ""))).toBe(true);
    expect(errors.some((e) => /No such container/.test(e ?? ""))).toBe(true);
    expect(result.results.map((r) => r.item.category)).toEqual([
      ...result.results.map((r) => r.item.category),
    ].sort((a, b) => order.indexOf(a) - order.indexOf(b)));

    const after = planDebloat(await docker.diskUsage());
    for (const cat of ["danglingImages", "unusedImages", "orphanedVolumes", "buildCache"] as const) {
      expect(after.categories[cat].items).toEqual([]);
    }
    expect(after.categories.exitedContainers).toEqual(before.categories.exitedContainers);
    expect(after.totalBytes).toBe(before.totalBytes - result.reclaimedBytes);
  });

  it("removes containers before images so a container's image can go in the same run", async () => {
    const docker = createMockDocker({ dataDir: "/tmp/home-test" });
    const du = await docker.diskUsage();
    const whoami = du.containers.find((c) => c.name === "whoami-test")!;
    const items: DebloatItem[] = [
      { id: whoami.imageId, category: "unusedImages", label: whoami.image, detail: "", bytes: 1 },
      { id: whoami.id, category: "exitedContainers", label: whoami.name, detail: "", bytes: whoami.sizeRw ?? 0 },
    ];
    const result = await executeCleanup(docker, items);
    expect(result.failed).toBe(0);
    expect(result.results.map((r) => r.item.category)).toEqual(["exitedContainers", "unusedImages"]);
    const fresh = await docker.diskUsage();
    expect(fresh.images.some((i) => i.id === whoami.imageId)).toBe(false);
    expect(fresh.containers.some((c) => c.id === whoami.id)).toBe(false);
  });

  it("batches build cache into one call and fails the whole batch on error", async () => {
    const docker = createMockDocker();
    const calls: string[][] = [];
    docker.pruneBuildCache = async (ids) => {
      calls.push(ids);
      throw new Error("boom");
    };
    const plan = planDebloat(await docker.diskUsage());
    const result = await executeCleanup(docker, plan.categories.buildCache.items);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(4);
    expect(result).toMatchObject({ reclaimedBytes: 0, failed: 4 });
    expect(result.results.every((r) => r.error === "boom")).toBe(true);
  });

  it("maps per-id prune outcomes onto the right items, keeping partial failures partial", async () => {
    const docker = createMockDocker();
    const doomed = "k4yh2m8q1x0w9v7c3b5n6z1a2"; // a seeded build cache record
    docker.pruneBuildCache = async (ids) => ({
      reclaimedBytes: 0,
      results: ids.map((id) =>
        id === doomed ? { id, ok: false, error: "the daemon rejected this entry" } : { id, ok: true },
      ),
    });
    const plan = planDebloat(await docker.diskUsage());
    const items = plan.categories.buildCache.items;
    expect(items.some((i) => i.id === doomed)).toBe(true);

    const result = await executeCleanup(docker, items);
    expect(result.failed).toBe(1);
    const failed = result.results.find((r) => !r.ok)!;
    expect(failed.item.id).toBe(doomed);
    expect(failed.error).toBe("the daemon rejected this entry");
    expect(result.reclaimedBytes).toBe(sumBytes(items.filter((i) => i.id !== doomed)));
  });

  it("reports a missing build cache record as a per-item failure in the mock", async () => {
    const docker = createMockDocker();
    const ghost: DebloatItem = { id: "no-such-cache", category: "buildCache", label: "cache", detail: "", bytes: 5 };
    const result = await executeCleanup(docker, [ghost]);
    expect(result.failed).toBe(1);
    expect(result.results[0].error).toContain("No such build cache entry");
    expect(result.reclaimedBytes).toBe(0);
  });
});

const order = ["exitedContainers", "danglingImages", "unusedImages", "orphanedVolumes", "buildCache"];
