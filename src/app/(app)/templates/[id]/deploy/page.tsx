import type { Metadata } from "next";
import { displayName } from "@/components/templates/shared";
import { TemplateWizard } from "@/components/templates/template-wizard";
import { listTemplates, type CatalogSource } from "@/lib/templates/catalog";
import { loadTargetProject, param } from "../../target";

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
    return { title: t ? `Deploy ${displayName(t)}` : "Deploy template" };
  } catch {
    return { title: "Deploy template" };
  }
}

/**
 * Setup wizard as a full page (mobile friendly). The template itself is fetched client-side so
 * the Configuration step can re-resolve it with a domain/email/username.
 */
export default async function TemplateDeployPage({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = await searchParams;
  const { target, missing } = await loadTargetProject(param(sp.project));
  let source: CatalogSource | null = null;
  try {
    source = (await listTemplates()).source;
  } catch {
    source = null;
  }
  return <TemplateWizard templateId={id} source={source} target={target} missingProject={missing} />;
}
