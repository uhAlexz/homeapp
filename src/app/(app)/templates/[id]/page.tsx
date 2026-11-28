import type { Metadata } from "next";
import { TemplateDetailError, TemplateDetailView, type TemplateOverview } from "@/components/templates/template-detail";
import { displayName } from "@/components/templates/shared";
import { ServiceError } from "@/lib/errors";
import { getTemplate, listTemplates, type CatalogSource } from "@/lib/templates/catalog";
import { loadTargetProject, param } from "../target";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  try {
    const { templates } = await listTemplates();
    const t = templates.find((x) => x.id === id);
    return { title: t ? displayName(t) : "Template" };
  } catch {
    return { title: "Template" };
  }
}

/** Template details: header, services, compose preview, warnings. `?project=` carries through to the wizard. */
export default async function TemplateDetailPage({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = await searchParams;
  const { target, missing } = await loadTargetProject(param(sp.project));

  let overview: TemplateOverview;
  let source: CatalogSource | null = null;
  try {
    const t = await getTemplate(id);
    source = (await listTemplates()).source;
    const { setup, templateToml: _toml, ...summary } = t;
    void _toml;
    overview = {
      ...summary,
      compose: setup.compose,
      services: setup.services,
      domains: setup.domains,
      mountPaths: setup.mounts.map((m) => m.filePath),
      envCount: setup.env.length,
      secretCount: setup.env.filter((e) => e.generated).length,
      warnings: setup.warnings,
    };
  } catch (err) {
    if (err instanceof ServiceError) {
      return <TemplateDetailError id={id} error={err.message} hint={err.hint} status={err.status} />;
    }
    console.error("template detail failed", err);
    return (
      <TemplateDetailError
        id={id}
        error="Home ran into a problem loading this template."
        hint="Try again in a moment. If it keeps failing, check the server logs."
        status={500}
      />
    );
  }

  return <TemplateDetailView template={overview} source={source} target={target} missingProject={missing} />;
}
