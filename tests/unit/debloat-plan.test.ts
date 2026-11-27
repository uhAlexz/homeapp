import { describe, expect, it } from "vitest";
import { planDebloat, selectFromPlan, sumBytes } from "@/lib/debloat/plan";
import type { ContainerSummary, DiskUsage, ImageInfo, VolumeInfo } from "@/lib/docker/types";

const img = (id: string, repoTags: string[], size: number, sharedSize: number): ImageInfo => ({
  id: `sha256:${id.padEnd(64, "0")}`,
  repoTags,
  size,
  sharedSize,
  containers: 0,
  createdAt: 0,
});
const vol = (name: string, size: number, refCount: number): VolumeInfo => ({
  name,
  driver: "local",
  mountpoint: `/v/${name}`,
  size,
  refCount,
  labels: {},
});
const ctr = (name: string, state: ContainerSummary["state"], imageId: string, sizeRw?: number): ContainerSummary => ({
  id: `c-${name}`,
  name,
  image: "x",
  imageId,
  state,
  status: state,
  labels: {},
  createdAt: 0,
  ...(sizeRw !== undefined ? { sizeRw } : {}),
});

const images = [
  img("aaa111", [], 500, 100),
  img("bbb222", ["<none>:<none>"], 300, -1),
  img("ccc333", [], 999, 0),
  img("ddd444", ["postgres:14"], 1000, 1200),
  img("eee555", ["node:18-alpine", "node:18"], 800, 0),
  img("fff666", ["nginx:latest"], 700, 50),
  img("ggg777", ["redis:7"], 400, 0),
];
const du: DiskUsage = {
  images,
  containers: [
    ctr("web", "running", images[5].id, 5),
    ctr("old", "exited", images[2].id, 250),
    ctr("fresh", "created", images[6].id),
    ctr("zombie", "dead", "sha256:gone", 40),
    ctr("loop", "restarting", images[6].id, 999),
  ],
  volumes: [vol("used", 100, 1), vol("orphan", 600, 0), vol("unknown-size", -1, 0), vol("unknown-ref", 900, -1)],
  buildCache: [
    { id: "b1", type: "regular", description: "npm ci", size: 70, inUse: false, shared: false },
    { id: "b2", type: "regular", description: "go build", size: 30, inUse: true, shared: false },
    { id: "b3", type: "exec.cachemount", description: "", size: 20, inUse: false, shared: true },
  ],
};

describe("planDebloat", () => {
  const plan = planDebloat(du, new Date("2024-09-14T00:00:00Z"));
  const ids = (cat: keyof typeof plan.categories) => plan.categories[cat].items.map((i) => i.id);

  it("finds dangling images with shared size math and skips referenced ones", () => {
    expect(ids("danglingImages")).toEqual([images[0].id, images[1].id]);
    expect(plan.categories.danglingImages.items.map((i) => i.bytes)).toEqual([400, 300]);
    expect(plan.categories.danglingImages.items[0].label).toBe("aaa111000000");
    expect(plan.categories.danglingImages.bytes).toBe(700);
  });

  it("finds unused tagged images", () => {
    expect(ids("unusedImages")).toEqual([images[4].id, images[3].id]);
    expect(plan.categories.unusedImages.items.map((i) => i.bytes)).toEqual([800, 0]);
    expect(plan.categories.unusedImages.items[0].label).toBe("node:18-alpine");
  });

  it("finds orphaned volumes, treating refCount -1 as in use", () => {
    expect(ids("orphanedVolumes")).toEqual(["orphan", "unknown-size"]);
    expect(plan.categories.orphanedVolumes.bytes).toBe(600);
  });

  it("finds exited, created and dead containers", () => {
    expect(ids("exitedContainers")).toEqual(["c-old", "c-zombie", "c-fresh"]);
    expect(plan.categories.exitedContainers.bytes).toBe(290);
  });

  it("excludes in-use build cache", () => {
    expect(ids("buildCache")).toEqual(["b1", "b3"]);
    expect(plan.categories.buildCache.bytes).toBe(90);
  });

  it("totals equal the sum of categories", () => {
    const sum = Object.values(plan.categories).reduce((a, c) => a + c.bytes, 0);
    expect(plan.totalBytes).toBe(sum);
    expect(plan.totalBytes).toBe(700 + 800 + 600 + 290 + 90);
    expect(plan.scannedAt).toBe("2024-09-14T00:00:00.000Z");
    for (const c of Object.values(plan.categories)) expect(c.bytes).toBe(sumBytes(c.items));
  });

  it("selectFromPlan intersects with plan, ignores unknown ids and dedupes", () => {
    const picked = selectFromPlan(plan, {
      danglingImages: [images[0].id, images[0].id, "sha256:nope"],
      unusedImages: [images[5].id],
      buildCache: ["b2", "b3"],
      orphanedVolumes: ["used"],
    });
    expect(picked.map((i) => i.id)).toEqual([images[0].id, "b3"]);
    expect(sumBytes(picked)).toBe(420);
    expect(selectFromPlan(plan, {})).toEqual([]);
  });
});
