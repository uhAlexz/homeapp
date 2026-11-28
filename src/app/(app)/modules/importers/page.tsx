import { PageBody, PageHeader } from "@/components/page-header";
import { ImportersClient } from "@/components/importers/importers-client";
import { isDemoMode } from "@/lib/docker";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Importers" };
}

export default function ImportersPage() {
  return (
    <>
      <PageHeader
        title="Importers"
        description="Bring over apps and projects from Dokploy or Umbrel."
      />
      <PageBody className="max-w-3xl">
        <ImportersClient demo={isDemoMode()} />
      </PageBody>
    </>
  );
}
