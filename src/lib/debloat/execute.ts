import type { CleanupItemResult, CleanupResult, DebloatCategory, DebloatItem, DockerClient } from "../docker/types";
import { DEBLOAT_CATEGORIES } from "./plan";

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function executeCleanup(client: DockerClient, items: DebloatItem[]): Promise<CleanupResult> {
  const seen = new Set<string>();
  const byCat = new Map<DebloatCategory, DebloatItem[]>(DEBLOAT_CATEGORIES.map((c) => [c, []]));
  for (const item of items) {
    const key = `${item.category}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    byCat.get(item.category)?.push(item);
  }

  const results: CleanupItemResult[] = [];
  const single: Record<Exclude<DebloatCategory, "buildCache">, (id: string) => Promise<void>> = {
    exitedContainers: (id) => client.removeContainer(id),
    danglingImages: (id) => client.removeImage(id),
    unusedImages: (id) => client.removeImage(id),
    orphanedVolumes: (name) => client.removeVolume(name),
  };

  for (const cat of DEBLOAT_CATEGORIES) {
    const list = byCat.get(cat) ?? [];
    if (list.length === 0) continue;
    if (cat === "buildCache") {
      try {
        // Per-id outcomes: daemons that reject some entries still prune the rest.
        const prune = await client.pruneBuildCache(list.map((i) => i.id));
        const byId = new Map(prune.results.map((r) => [r.id, r]));
        for (const item of list) {
          const r = byId.get(item.id);
          if (r && !r.ok) results.push({ item, ok: false, error: r.error ?? "Prune failed" });
          else results.push({ item, ok: true });
        }
      } catch (err) {
        for (const item of list) results.push({ item, ok: false, error: errorMessage(err) });
      }
      continue;
    }
    for (const item of list) {
      try {
        await single[cat](item.id);
        results.push({ item, ok: true });
      } catch (err) {
        results.push({ item, ok: false, error: errorMessage(err) });
      }
    }
  }

  return {
    results,
    reclaimedBytes: results.reduce((acc, r) => acc + (r.ok ? r.item.bytes : 0), 0),
    failed: results.filter((r) => !r.ok).length,
  };
}
