import type {
  DebloatCategory,
  DebloatItem,
  DebloatPlan,
  DebloatSelection,
  DiskUsage,
  ImageInfo,
} from "../docker/types";

export const DEBLOAT_CATEGORIES: DebloatCategory[] = [
  "exitedContainers",
  "danglingImages",
  "unusedImages",
  "orphanedVolumes",
  "buildCache",
];

export function shortId(id: string): string {
  return id.replace(/^sha256:/, "").slice(0, 12);
}

export function realTags(image: ImageInfo): string[] {
  return image.repoTags.filter((t) => t && t !== "<none>:<none>");
}

export function imageReclaimBytes(image: ImageInfo): number {
  return image.sharedSize >= 0 ? Math.max(0, image.size - image.sharedSize) : Math.max(0, image.size);
}

const byBytes = (a: DebloatItem, b: DebloatItem) => b.bytes - a.bytes || a.label.localeCompare(b.label);

export function sumBytes(items: DebloatItem[]): number {
  return items.reduce((acc, i) => acc + i.bytes, 0);
}

export function planDebloat(du: DiskUsage, now = new Date()): DebloatPlan {
  const referenced = new Set(du.containers.map((c) => c.imageId));
  const items: Record<DebloatCategory, DebloatItem[]> = {
    exitedContainers: [],
    danglingImages: [],
    unusedImages: [],
    orphanedVolumes: [],
    buildCache: [],
  };

  for (const img of du.images) {
    if (referenced.has(img.id)) continue;
    const tags = realTags(img);
    const bytes = imageReclaimBytes(img);
    if (tags.length === 0) {
      items.danglingImages.push({
        id: img.id,
        category: "danglingImages",
        label: shortId(img.id),
        detail: "Untagged image layer",
        bytes,
      });
    } else {
      items.unusedImages.push({
        id: img.id,
        category: "unusedImages",
        label: tags[0],
        detail: tags.length > 1 ? `Also tagged ${tags.slice(1).join(", ")}` : "Not used by any container",
        bytes,
      });
    }
  }

  for (const v of du.volumes) {
    if (v.refCount !== 0) continue;
    items.orphanedVolumes.push({
      id: v.name,
      category: "orphanedVolumes",
      label: v.name,
      detail: `${v.driver} volume`,
      bytes: Math.max(0, v.size),
    });
  }

  for (const c of du.containers) {
    if (c.state !== "exited" && c.state !== "created" && c.state !== "dead") continue;
    items.exitedContainers.push({
      id: c.id,
      category: "exitedContainers",
      label: c.name,
      detail: `${c.image}, ${c.status}`,
      bytes: Math.max(0, c.sizeRw ?? 0),
    });
  }

  for (const b of du.buildCache) {
    if (b.inUse) continue;
    items.buildCache.push({
      id: b.id,
      category: "buildCache",
      label: b.description || shortId(b.id),
      detail: `${b.type}${b.shared ? ", shared" : ""}`,
      bytes: Math.max(0, b.size),
    });
  }

  const categories = Object.fromEntries(
    DEBLOAT_CATEGORIES.map((cat) => {
      const list = items[cat].sort(byBytes);
      return [cat, { items: list, bytes: sumBytes(list) }];
    }),
  ) as DebloatPlan["categories"];

  return {
    categories,
    totalBytes: DEBLOAT_CATEGORIES.reduce((acc, cat) => acc + categories[cat].bytes, 0),
    scannedAt: now.toISOString(),
  };
}

export function selectFromPlan(plan: DebloatPlan, selection: DebloatSelection): DebloatItem[] {
  const out: DebloatItem[] = [];
  for (const cat of DEBLOAT_CATEGORIES) {
    const ids = selection[cat];
    if (!ids?.length) continue;
    const wanted = new Set(ids);
    for (const item of plan.categories[cat].items) if (wanted.has(item.id)) out.push(item);
  }
  return out;
}
