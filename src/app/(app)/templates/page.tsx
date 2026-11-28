import { TemplatesCatalog } from "@/components/templates/templates-catalog";
import { parseSort } from "@/components/templates/shared";
import { loadTargetProject, param } from "./target";

export const dynamic = "force-dynamic";

export const metadata = { title: "Templates" };

/** Catalog: `?q=` search, `?tag=`, `?sort=popular|name|updated`, `?project=<slug>` (add to a project). */
export default async function TemplatesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const { target, missing } = await loadTargetProject(param(sp.project));
  return (
    <TemplatesCatalog
      initialQuery={param(sp.q) ?? ""}
      initialTag={param(sp.tag)}
      initialSort={parseSort(param(sp.sort))}
      target={target}
      missingProject={missing}
    />
  );
}
