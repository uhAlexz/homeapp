import { ServiceError } from "@/lib/errors";
import { listStacks, resolveProject } from "@/lib/stacks/service";
import type { TargetProject } from "@/components/templates/project-banner";

/** First value of a search param. */
export function param(value: string | string[] | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v && v.trim() ? v.trim() : null;
}

/**
 * Resolve `?project=<slug>` (adding a template to an existing project). Unknown slugs come
 * back as `missing` so the page can say so instead of silently creating a new project.
 */
export async function loadTargetProject(
  slug: string | null,
): Promise<{ target: TargetProject | null; missing: string | null }> {
  if (!slug) return { target: null, missing: null };
  try {
    const project = await resolveProject(slug);
    const stacks = await listStacks(project.id);
    return {
      target: { id: project.id, slug: project.slug, name: project.name, stackNames: stacks.map((s) => s.name) },
      missing: null,
    };
  } catch (err) {
    if (err instanceof ServiceError && err.status === 404) return { target: null, missing: slug };
    throw err;
  }
}
