"use client";

import Link from "next/link";
import { Network } from "@/components/icons";
import type { useApiGet } from "@/components/project/tabs/tab-shared";
import { ErrorPanel } from "@/components/project/tabs/tab-shared";
import { EmptyState } from "@/components/projects/parts";
import { StatusDot, type StatusDotStatus } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CloudflareTunnelsResponse, CloudflareTunnelView } from "@/lib/cloudflare/types";

const TUNNEL_STATUS: Record<string, { dot: StatusDotStatus; label: string }> = {
  healthy: { dot: "running", label: "Healthy" },
  degraded: { dot: "partial", label: "Degraded" },
  down: { dot: "degraded", label: "Down" },
  inactive: { dot: "stopped", label: "Inactive" },
};

function tunnelStatus(status: string | null): { dot: StatusDotStatus; label: string } {
  if (status && TUNNEL_STATUS[status]) return TUNNEL_STATUS[status];
  return { dot: "stopped", label: status ?? "Unknown" };
}

/** Tunnels across the connected accounts, with live connector status and their Home domains. */
export function TunnelsCard({
  query,
  hasIntegrations,
}: {
  query: ReturnType<typeof useApiGet<CloudflareTunnelsResponse>>;
  /** A Cloudflare integration exists (connected or broken); null = still unknown. */
  hasIntegrations: boolean | null;
}) {
  const tunnels = query.data?.tunnels ?? null;
  return (
    <Card size="sm" data-testid="cf-tunnels">
      <CardHeader>
        <CardTitle>Tunnels</CardTitle>
        <CardDescription>
          Cloudflare Tunnels carry traffic to your projects — no open ports, no public IP needed.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {query.error && !tunnels ? (
          <ErrorPanel
            title="Couldn't load the tunnels"
            error={query.error}
            onRetry={() => void query.reload()}
            testId="cf-tunnels-error"
          />
        ) : !tunnels ? (
          <div className="space-y-2" aria-busy="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ) : tunnels.length === 0 ? (
          <EmptyState
            icon={Network}
            title="No tunnels yet"
            description={
              hasIntegrations === false
                ? "Connect Cloudflare first — tunnels show up once an account is linked."
                : "Home creates a tunnel the first time you add a Cloudflare domain to a project."
            }
            action={
              hasIntegrations !== false ? (
                <Button asChild size="sm" className="max-md:h-11" data-testid="cf-tunnels-projects">
                  <Link href="/projects">Open projects</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tunnel</TableHead>
                  <TableHead className="hidden sm:table-cell">Account</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden md:table-cell">Connections</TableHead>
                  <TableHead className="hidden lg:table-cell">Routes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tunnels.map((t) => (
                  <TunnelRow key={`${t.integrationId}:${t.id}`} tunnel={t} />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TunnelRow({ tunnel }: { tunnel: CloudflareTunnelView }) {
  const status = tunnelStatus(tunnel.status);
  return (
    <TableRow data-testid={`cf-tunnel-${tunnel.id}`}>
      <TableCell>
        <span className="font-mono text-[13px]">{tunnel.name}</span>
        {tunnel.managedByHome ? (
          <Badge variant="outline" className="ml-2 font-normal text-muted-foreground">
            Home
          </Badge>
        ) : null}
      </TableCell>
      <TableCell className="hidden text-muted-foreground sm:table-cell">{tunnel.integrationName}</TableCell>
      <TableCell>
        <span className="inline-flex items-center gap-1.5" data-testid={`cf-tunnel-status-${tunnel.id}`}>
          <StatusDot status={status.dot} label={status.label} />
          <span className="text-sm">{status.label}</span>
        </span>
      </TableCell>
      <TableCell className="hidden tabular-nums md:table-cell">{tunnel.connections}</TableCell>
      <TableCell className="hidden lg:table-cell">
        {tunnel.domains.length === 0 ? (
          <span className="text-muted-foreground">No Home domains</span>
        ) : (
          <span className="flex flex-wrap gap-x-2 gap-y-1">
            {tunnel.domains.map((d) => (
              <span key={d.id} className="inline-flex items-center gap-1.5">
                {d.projectSlug ? (
                  <Link
                    href={`/projects/${encodeURIComponent(d.projectSlug)}/domains`}
                    className="truncate font-mono text-xs underline-offset-2 hover:underline"
                    title={d.projectName ?? d.hostname ?? undefined}
                  >
                    {d.hostname}
                  </Link>
                ) : (
                  <span className="truncate font-mono text-xs">{d.hostname}</span>
                )}
              </span>
            ))}
          </span>
        )}
      </TableCell>
    </TableRow>
  );
}
