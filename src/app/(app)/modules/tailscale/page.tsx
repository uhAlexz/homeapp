import { PageBody, PageHeader } from "@/components/page-header";
import { TailscaleView } from "@/components/modules/tailscale/tailscale-view";

export const dynamic = "force-dynamic";

export const metadata = { title: "Tailscale" };

/** Tailscale module: tailnet connection, this device, peers and shared apps. */
export default function TailscaleModulePage() {
  return (
    <>
      <PageHeader
        title="Tailscale"
        description="Devices on your tailnet and apps shared privately over Serve."
      />
      <PageBody className="max-w-4xl">
        <TailscaleView />
      </PageBody>
    </>
  );
}
