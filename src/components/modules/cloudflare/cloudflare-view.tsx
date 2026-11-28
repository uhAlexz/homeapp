"use client";

import { useEffect } from "react";
import { useApiGet } from "@/components/project/tabs/tab-shared";
import type {
  CloudflareStatusResponse,
  CloudflareTunnelsResponse,
  CloudflareZonesResponse,
} from "@/lib/cloudflare/types";
import { ConnectionsCard } from "./connections-card";
import { TunnelsCard } from "./tunnels-card";
import { ZonesCard } from "./zones-card";

/**
 * Cloudflare module view: connected accounts, tunnels and the DNS editor.
 * Status + zones load once and refetch after mutations; tunnels poll — their
 * connector state changes on its own.
 */
export function CloudflareView() {
  const statusQ = useApiGet<CloudflareStatusResponse>("/api/cloudflare/status");
  const zonesQ = useApiGet<CloudflareZonesResponse>("/api/cloudflare/zones");
  const tunnelsQ = useApiGet<CloudflareTunnelsResponse>("/api/cloudflare/tunnels");

  useEffect(() => {
    const t = window.setInterval(() => {
      if (document.hidden) return;
      void tunnelsQ.reload();
    }, 8_000);
    const onVisible = () => {
      if (!document.hidden) void tunnelsQ.reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // tunnelsQ.reload is stable — the query object re-creates each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // null while the status endpoint hasn't answered — cards show skeletons, not wrong empty states.
  const hasIntegrations = statusQ.data ? statusQ.data.integrations.length > 0 : null;

  return (
    <div className="space-y-4">
      <ConnectionsCard query={statusQ} />
      <TunnelsCard query={tunnelsQ} hasIntegrations={hasIntegrations} />
      <ZonesCard
        zones={zonesQ.data?.zones ?? null}
        loading={zonesQ.loading}
        error={zonesQ.error}
        onRetry={() => void zonesQ.reload()}
        hasIntegrations={hasIntegrations}
      />
    </div>
  );
}
