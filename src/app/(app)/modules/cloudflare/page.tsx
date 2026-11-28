import { PageBody, PageHeader } from "@/components/page-header";
import { CloudflareView } from "@/components/modules/cloudflare/cloudflare-view";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Cloudflare" };
}

/** Cloudflare module page: account state, tunnels and the zone DNS editor. */
export default function CloudflareModulePage() {
  return (
    <>
      <PageHeader
        title="Cloudflare"
        description="Manage DNS records and expose projects through one-click tunnels."
      />
      <PageBody className="max-w-4xl">
        <CloudflareView />
      </PageBody>
    </>
  );
}
