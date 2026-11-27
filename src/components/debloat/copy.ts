import type { DebloatCategory } from "@/lib/docker/types";

export interface CategoryMeta {
  name: string;
  description: string;
  empty: string;
  singular: string;
  plural: string;
  defaultSelected: boolean;
}

export const CATEGORY_META: Record<DebloatCategory, CategoryMeta> = {
  exitedContainers: {
    name: "Exited containers",
    description: "Stopped containers and ones that never started. Their volumes are kept.",
    empty: "No exited containers. Nice and tidy.",
    singular: "exited container",
    plural: "exited containers",
    defaultSelected: true,
  },
  danglingImages: {
    name: "Dangling images",
    description: "Untagged layers left behind by rebuilds and updates.",
    empty: "No dangling images. Nice and tidy.",
    singular: "dangling image",
    plural: "dangling images",
    defaultSelected: true,
  },
  unusedImages: {
    name: "Unused images",
    description:
      "Tagged images no container uses. You may need to pull them again later, so they're not selected by default.",
    empty: "No unused images. Every image is in use.",
    singular: "unused image",
    plural: "unused images",
    defaultSelected: false,
  },
  orphanedVolumes: {
    name: "Orphaned volumes",
    description: "Volumes no container uses. Their data is deleted for good.",
    empty: "No orphaned volumes. Nice and tidy.",
    singular: "orphaned volume",
    plural: "orphaned volumes",
    defaultSelected: true,
  },
  buildCache: {
    name: "Build cache",
    description: "Build layers that aren't in use. Your next build may take a little longer.",
    empty: "No unused build cache. Nice and tidy.",
    singular: "build cache entry",
    plural: "build cache entries",
    defaultSelected: true,
  },
};

export function countLabel(cat: DebloatCategory, n: number): string {
  const meta = CATEGORY_META[cat];
  return `${n} ${n === 1 ? meta.singular : meta.plural}`;
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Stable, selector-safe id for data-testid attributes. */
export function testIdFor(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "-");
}

export function exactBytes(bytes: number): string {
  return `${bytes.toLocaleString("en-US")} bytes`;
}

/** "Jan 5, 2026, 3:04 PM" in the viewer's locale. Client-only (call after mount). */
export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function scannedLabel(scannedAt: string, now: number): string {
  const at = new Date(scannedAt);
  if (now - at.getTime() < 60_000) return "Scanned just now";
  return `Scanned at ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}
