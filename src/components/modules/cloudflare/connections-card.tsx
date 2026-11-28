"use client";

import Link from "next/link";
import { Cloud, Link as LinkIcon } from "@/components/icons";
import { connectHref } from "@/components/integrations/providers";
import type { useApiGet } from "@/components/project/tabs/tab-shared";
import { ErrorPanel } from "@/components/project/tabs/tab-shared";
import { EmptyState } from "@/components/projects/parts";
import { StatusDot } from "@/components/status-dot";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { CloudflareStatusResponse } from "@/lib/cloudflare/types";

/** Saved Cloudflare accounts and whether their token currently works. */
export function ConnectionsCard({
  query,
}: {
  query: ReturnType<typeof useApiGet<CloudflareStatusResponse>>;
}) {
  const integrations = query.data?.integrations ?? null;
  return (
    <Card size="sm" data-testid="cf-connections">
      <CardHeader>
        <CardTitle>Connections</CardTitle>
        <CardDescription>Cloudflare accounts Home can manage zones, DNS records and tunnels with.</CardDescription>
        <CardAction>
          {integrations && integrations.length > 0 ? (
            <Button asChild variant="outline" size="sm" className="max-md:h-11" data-testid="cf-integrations-manage">
              <Link href="/settings/integrations">Manage</Link>
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent>
        {query.error && !integrations ? (
          <ErrorPanel
            title="Couldn't load the connections"
            error={query.error}
            onRetry={() => void query.reload()}
            testId="cf-connections-error"
          />
        ) : !integrations ? (
          <div className="space-y-2" aria-busy="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ) : integrations.length === 0 ? (
          <EmptyState
            icon={Cloud}
            title="No Cloudflare account connected"
            description="Connect an API token to manage DNS records and put projects behind Cloudflare Tunnels."
            action={
              <Button asChild size="sm" className="max-md:h-11" data-testid="cf-connect">
                <Link href={connectHref("cloudflare")}>
                  <LinkIcon size={14} aria-hidden />
                  Connect Cloudflare
                </Link>
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {integrations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5" data-testid={`cf-integration-${i.id}`}>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                  <Cloud size={16} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{i.name}</p>
                  {i.state === "connected" ? (
                    <p className="truncate text-xs text-muted-foreground">
                      {i.accountLabel ?? "Connected"}
                      {i.zones !== null ? ` — ${i.zones} zone${i.zones === 1 ? "" : "s"}` : ""}
                      {i.tunnelName ? `, tunnel ${i.tunnelName}` : ""}
                    </p>
                  ) : (
                    <p className="truncate text-xs text-muted-foreground" title={i.error ?? undefined}>
                      {i.error ?? "The saved token stopped working."}
                    </p>
                  )}
                </div>
                {i.state === "connected" ? (
                  <span className="inline-flex items-center gap-1.5 text-sm">
                    <StatusDot status="running" label="Connected" />
                    Connected
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm">
                      <StatusDot status="degraded" label="Needs attention" />
                      Needs attention
                    </span>
                    <Button asChild variant="outline" size="sm" className="max-md:h-11" data-testid={`cf-fix-${i.id}`}>
                      <Link href={connectHref("cloudflare")}>Fix connection</Link>
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
