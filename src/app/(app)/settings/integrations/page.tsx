import { requireUser } from "@/lib/auth/guards";
import { listIntegrations } from "@/lib/integrations/service";
import { getProviderCatalog } from "@/components/integrations/catalog";
import { IntegrationsHub } from "@/components/integrations/integrations-hub";
import { isProviderKind } from "@/components/integrations/providers";
import { SettingsPage } from "@/components/settings/settings-page";

export const dynamic = "force-dynamic";

export const metadata = { title: "Integrations" };

type SearchParams = Record<string, string | string[] | undefined>;

export default async function SettingsIntegrationsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requireUser();
  const params = await searchParams;
  const raw = Array.isArray(params.connect) ? params.connect[0] : params.connect;
  const connect = isProviderKind(raw) ? raw : null;
  const integrations = await listIntegrations();

  return (
    <SettingsPage title="Integrations" description="Connect the services Home works with.">
      {/* Keyed so following another ?connect= link while on this page reopens the flow. */}
      <IntegrationsHub
        key={connect ?? "none"}
        initial={integrations}
        catalog={getProviderCatalog()}
        initialConnect={connect}
      />
    </SettingsPage>
  );
}
