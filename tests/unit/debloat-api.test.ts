import { describe, expect, it } from "vitest";
import {
  CLEANUP_ACTION,
  cleanupBodySchema,
  listCleanupHistory,
  runCleanup,
  type CleanupAuditDetails,
} from "@/app/api/debloat/service";
import { listAudit } from "@/lib/db/audit";
import { createTestDb } from "@/lib/db/client";
import { planDebloat, sumBytes } from "@/lib/debloat/plan";
import { createMockDocker } from "@/lib/docker/mock";

const ids = (items: { id: string }[]) => items.map((i) => i.id);

describe("runCleanup", () => {
  it("removes only the intersection with a fresh plan and audits exact bytes", async () => {
    const client = createMockDocker({ dataDir: "/tmp/home-test" });
    const db = createTestDb();
    const before = planDebloat(await client.diskUsage());
    const dangling = before.categories.danglingImages.items;
    const cache = before.categories.buildCache.items;
    expect(dangling.length).toBeGreaterThan(1);
    expect(cache.length).toBeGreaterThan(1);

    const picked = [dangling[0], ...cache];
    const running = (await client.listContainers()).find((c) => c.state === "running")!;
    const outcome = await runCleanup({
      client,
      userId: "user-1",
      db,
      selection: {
        danglingImages: [dangling[0].id, "sha256:does-not-exist"],
        buildCache: [...ids(cache), "not-a-cache-entry"],
        // In use, so never part of the plan: must be ignored, not attempted.
        exitedContainers: [running.id],
        orphanedVolumes: ["immich_upload"],
      },
    });

    if (!outcome.ok) throw new Error("expected cleanup to run");
    expect(outcome.result.failed).toBe(0);
    expect(outcome.result.results.map((r) => r.item.id).sort()).toEqual(ids(picked).sort());
    expect(outcome.result.reclaimedBytes).toBe(sumBytes(picked));

    // Untouched by cleanup
    const du = await client.diskUsage();
    expect(du.containers.some((c) => c.id === running.id)).toBe(true);
    expect(du.volumes.some((v) => v.name === "immich_upload")).toBe(true);
    expect(du.images.some((i) => i.id === dangling[1].id)).toBe(true);

    // Follow-up plan no longer contains removed items
    const after = outcome.plan;
    const removedIds = new Set(ids(picked));
    for (const cat of Object.keys(after.categories) as (keyof typeof after.categories)[]) {
      expect(after.categories[cat].items.some((i) => removedIds.has(i.id))).toBe(false);
    }
    expect(ids(after.categories.danglingImages.items)).toContain(dangling[1].id);
    expect(after.totalBytes).toBe(before.totalBytes - sumBytes(picked));

    // Exactly one audit row with exact totals
    const rows = await listAudit({ action: CLEANUP_ACTION }, db);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.userId).toBe("user-1");
    expect(row.target).toBe("docker");
    expect(row.bytesReclaimed).toBe(sumBytes(picked));
    const details = JSON.parse(row.details ?? "{}") as CleanupAuditDetails;
    expect(details.requested).toEqual({
      exitedContainers: 1,
      danglingImages: 2,
      orphanedVolumes: 1,
      buildCache: cache.length + 1,
    });
    expect(details.removed.reduce((acc, r) => acc + r.bytes, 0)).toBe(row.bytesReclaimed);
    expect(details.removed.map((r) => r.id).sort()).toEqual(ids(picked).sort());
    expect(details.failed).toEqual([]);

    const history = await listCleanupHistory(db);
    expect(history).toEqual([
      { id: row.id, at: row.at.toISOString(), bytesReclaimed: sumBytes(picked), removed: picked.length, failed: 0 },
    ]);
  });

  it("records per-item failures without counting their bytes", async () => {
    const client = createMockDocker({ dataDir: "/tmp/home-test" });
    const db = createTestDb();
    const plan = planDebloat(await client.diskUsage());
    const [bad, good] = plan.categories.orphanedVolumes.items;
    const original = client.removeVolume.bind(client);
    client.removeVolume = async (name) => {
      if (name === bad.id) throw new Error("volume is busy");
      return original(name);
    };

    const outcome = await runCleanup({
      client,
      userId: null,
      db,
      selection: { orphanedVolumes: [bad.id, good.id] },
    });
    if (!outcome.ok) throw new Error("expected cleanup to run");
    expect(outcome.result.failed).toBe(1);
    expect(outcome.result.reclaimedBytes).toBe(good.bytes);
    expect(ids(outcome.plan.categories.orphanedVolumes.items)).toContain(bad.id);
    expect(ids(outcome.plan.categories.orphanedVolumes.items)).not.toContain(good.id);

    const [row] = await listAudit({ action: CLEANUP_ACTION }, db);
    expect(row.bytesReclaimed).toBe(good.bytes);
    const details = JSON.parse(row.details ?? "{}") as CleanupAuditDetails;
    expect(details.failed).toEqual([
      { category: "orphanedVolumes", id: bad.id, label: bad.label, error: "volume is busy" },
    ]);
  });

  it("does nothing and writes no audit row when the intersection is empty", async () => {
    const client = createMockDocker({ dataDir: "/tmp/home-test" });
    const db = createTestDb();
    const before = planDebloat(await client.diskUsage());
    const outcome = await runCleanup({
      client,
      userId: "user-1",
      db,
      selection: { danglingImages: ["sha256:gone"], unusedImages: [] },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.plan.totalBytes).toBe(before.totalBytes);
    expect(await listAudit({ action: CLEANUP_ACTION }, db)).toEqual([]);
  });
});

describe("cleanupBodySchema", () => {
  it("requires confirm: true", () => {
    expect(cleanupBodySchema.safeParse({ selection: {} }).success).toBe(false);
    expect(cleanupBodySchema.safeParse({ confirm: false, selection: {} }).success).toBe(false);
    expect(cleanupBodySchema.safeParse({ confirm: "true", selection: {} }).success).toBe(false);
    expect(cleanupBodySchema.safeParse({ confirm: true, selection: { buildCache: ["a"] } }).success).toBe(true);
  });

  it("rejects unknown categories and more than 500 ids per category", () => {
    expect(cleanupBodySchema.safeParse({ confirm: true, selection: { networks: ["a"] } }).success).toBe(false);
    const many = Array.from({ length: 501 }, (_, i) => `id-${i}`);
    expect(cleanupBodySchema.safeParse({ confirm: true, selection: { buildCache: many } }).success).toBe(false);
    expect(
      cleanupBodySchema.safeParse({ confirm: true, selection: { buildCache: many.slice(0, 500) } }).success,
    ).toBe(true);
  });
});
