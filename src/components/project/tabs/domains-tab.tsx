"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ContextMenuTarget, copyText } from "@/components/context-menu";
import { Cloud, Copy, External, Link as LinkIcon, Network, Plus, type IconComponent } from "@/components/icons";
import { useProject } from "@/components/project/project-context";
import { StatusDot } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api-client";
import type { ContainerSummary } from "@/lib/docker/types";
import type { IntegrationView } from "@/lib/integrations/service";
import type { StackCompose } from "@/lib/stacks/service";
import { ComingSoonBadge, ErrorPanel, TabBody, useApiGet } from "./tab-shared";

interface PortInfo {
  container: number;
  host?: number;
  protocol: "tcp" | "udp";
  hostIp?: string;
}

interface ServiceRow {
  key: string;
  stackName: string;
  service: string;
  container: ContainerSummary | null;
  ports: PortInfo[];
  /** Ports come from the compose file (no container yet). */
  declared: boolean;
}

const noopSubscribe = () => () => undefined;
function useHostname(): string {
  return useSyncExternalStore(noopSubscribe, () => window.location.hostname, () => "");
}

/** Declared services per stack from GET /api/stacks/:id/compose (best effort; failures are ignored). */
function useDeclaredServices(stackIds: string[]): Record<string, StackCompose["validation"]["services"]> | null {
  const key = stackIds.join(",");
  const [state, setState] = useState<{ key: string; data: Record<string, StackCompose["validation"]["services"]> } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const ids = key ? key.split(",") : [];
    void Promise.all(
      ids.map(async (id) => {
        const out = await apiFetch<StackCompose>(`/api/stacks/${encodeURIComponent(id)}/compose`);
        return [id, out.ok ? out.data.validation.services : undefined] as const;
      }),
    ).then((entries) => {
      if (!cancelled) setState({ key, data: Object.fromEntries(entries) });
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return state && state.key === key ? state.data : null;
}

function accountLabel(i: IntegrationView): string | null {
  const a = i.account ?? {};
  for (const k of ["email", "login", "name", "tailnet", "accountName", "username", "user"]) {
    const v = (a as Record<string, unknown>)[k];
    if (typeof v === "string" && v) return v;
  }
  return null;
}

function PortList({ ports }: { ports: PortInfo[] }) {
  if (ports.length === 0) return <span className="text-muted-foreground">No ports</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {ports.map((p) => (
        <Badge key={`${p.container}/${p.protocol}/${p.host ?? ""}`} variant="outline" className="font-mono font-normal">
          {p.container}/{p.protocol}
          {p.host ? ` → ${p.host}` : ""}
        </Badge>
      ))}
    </span>
  );
}

function ProviderCard({
  kind,
  title,
  icon: Icon,
  description,
  integrations,
  loading,
}: {
  kind: "cloudflare" | "tailscale";
  title: string;
  icon: IconComponent;
  description: string;
  integrations: IntegrationView[] | null;
  loading: boolean;
}) {
  const mine = (integrations ?? []).filter((i) => i.kind === kind);
  const ok = mine.find((i) => i.status === "ok");
  const broken = !ok ? mine.find((i) => i.status === "error") : undefined;
  const connectHref = `/settings/integrations?connect=${kind}`;

  return (
    <Card size="sm" data-testid={`domains-provider-${kind}`}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
            <Icon size={16} aria-hidden />
          </span>
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
        <CardAction>
          {loading ? (
            <Skeleton className="h-5 w-20" />
          ) : ok ? (
            <span className="inline-flex items-center gap-1.5 text-sm" data-state="connected">
              <StatusDot status="running" label="Connected" />
              Connected
            </span>
          ) : broken ? (
            <span className="inline-flex items-center gap-1.5 text-sm" data-state="error">
              <StatusDot status="degraded" label="Needs attention" />
              Needs attention
            </span>
          ) : (
            <span className="text-sm text-muted-foreground" data-state="disconnected">
              Not connected
            </span>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        {ok ? (
          <p className="text-muted-foreground">
            Using {ok.name}
            {accountLabel(ok) ? ` (${accountLabel(ok)})` : ""}.
          </p>
        ) : broken ? (
          <p className="text-muted-foreground">{broken.lastError ?? "The saved credentials stopped working."} Reconnect to use it for domains.</p>
        ) : !loading ? (
          <p className="text-muted-foreground">Connect your account first; domains for this project will use it.</p>
        ) : null}
      </CardContent>
      <CardFooter className="flex-wrap justify-end gap-2">
        {!ok && !loading ? (
          <Button asChild variant="outline" size="sm" className="max-md:h-11" data-testid={`domains-connect-${kind}`}>
            <Link href={connectHref}>
              <LinkIcon size={14} aria-hidden />
              {broken ? "Fix connection" : "Connect"}
            </Link>
          </Button>
        ) : null}
        <Button size="sm" disabled className="max-md:h-11" data-testid={`domains-add-${kind}`}>
          <Plus size={14} aria-hidden />
          Add domain
        </Button>
        <ComingSoonBadge />
      </CardFooter>
    </Card>
  );
}

export function DomainsTab() {
  const { detail } = useProject();
  const { project, stacks } = detail;
  const containers = detail.group?.containers ?? [];
  const hostname = useHostname();
  const integrationsQ = useApiGet<{ integrations: IntegrationView[] }>("/api/integrations");
  const declared = useDeclaredServices(stacks.filter((s) => s.composePath).map((s) => s.id));

  // Services per stack: running containers first, then services the compose file declares without a container.
  const rows: ServiceRow[] = [];
  for (const s of stacks) {
    const mine = containers.filter((c) => c.composeProject === s.composeProject);
    for (const c of mine) {
      rows.push({
        key: c.id,
        stackName: s.name,
        service: c.composeService ?? c.name,
        container: c,
        ports: (c.ports ?? []).map((p) => ({ container: p.privatePort, host: p.publicPort, protocol: p.type, hostIp: p.ip })),
        declared: false,
      });
    }
    for (const svc of declared?.[s.id] ?? []) {
      if (mine.some((c) => c.composeService === svc.name || c.name === svc.containerName)) continue;
      rows.push({
        key: `${s.id}/${svc.name}`,
        stackName: s.name,
        service: svc.name,
        container: null,
        ports: svc.ports.map((p) => ({ container: p.target, host: p.published, protocol: p.protocol, hostIp: p.hostIp })),
        declared: true,
      });
    }
  }
  const stackProjects = new Set(stacks.map((s) => s.composeProject));
  for (const c of containers.filter((c) => !c.composeProject || !stackProjects.has(c.composeProject))) {
    rows.push({
      key: c.id,
      stackName: "Other containers",
      service: c.composeService ?? c.name,
      container: c,
      ports: (c.ports ?? []).map((p) => ({ container: p.privatePort, host: p.publicPort, protocol: p.type, hostIp: p.ip })),
      declared: false,
    });
  }

  const published = rows
    .filter((r) => r.container)
    .flatMap((r) => r.ports.filter((p) => p.host).map((p) => ({ row: r, port: p })));
  const multiStack = stacks.length > 1 || rows.some((r) => r.stackName === "Other containers");

  return (
    <TabBody>
      <Card size="sm">
        <CardHeader>
          <CardTitle>Domains</CardTitle>
          <CardDescription>
            Give a service a hostname like <span className="font-mono text-xs">photos.example.com</span> without opening
            ports on your router. Home will route it through Cloudflare Tunnel (public) or Tailscale Serve (your tailnet
            only), or publish a host port on your network. Pick a service and its container port; Home handles the rest.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
              <p>
                {stacks.length === 0
                  ? "This project has no stacks yet. Add one; its services and ports show up here."
                  : declared === null
                    ? "Loading services…"
                    : "No services found. Deploy a stack to see its services and ports."}
              </p>
              {stacks.length === 0 ? (
                <Button asChild size="sm" className="max-md:h-11">
                  <Link href={`/projects/${project.slug}/containers`}>Add a stack</Link>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Service</TableHead>
                    {multiStack ? <TableHead className="hidden md:table-cell">Stack</TableHead> : null}
                    <TableHead className="hidden sm:table-cell">Container</TableHead>
                    <TableHead>Container ports</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.key} data-testid={`domains-service-${r.service}`}>
                      <TableCell className="font-medium">{r.service}</TableCell>
                      {multiStack ? <TableCell className="hidden text-muted-foreground md:table-cell">{r.stackName}</TableCell> : null}
                      <TableCell className="hidden text-muted-foreground sm:table-cell">
                        {r.container ? (
                          <span className="font-mono text-xs">{r.container.name}</span>
                        ) : (
                          <span>Not created yet</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <PortList ports={r.ports} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {integrationsQ.error && !integrationsQ.data ? (
        <ErrorPanel title="Couldn't check your integrations" error={integrationsQ.error} onRetry={() => void integrationsQ.reload()} />
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <ProviderCard
          kind="cloudflare"
          title="Cloudflare Tunnel"
          icon={Cloud}
          description="Public HTTPS hostnames on your Cloudflare domain. No open ports, no public IP needed."
          integrations={integrationsQ.data?.integrations ?? null}
          loading={integrationsQ.loading && !integrationsQ.data}
        />
        <ProviderCard
          kind="tailscale"
          title="Tailscale Serve"
          icon={Network}
          description="HTTPS on your tailnet (machine.tailnet.ts.net). Only your devices can reach it."
          integrations={integrationsQ.data?.integrations ?? null}
          loading={integrationsQ.loading && !integrationsQ.data}
        />
      </div>

      <Card size="sm" data-testid="domains-host-ports">
        <CardHeader>
          <CardTitle>Host ports</CardTitle>
          <CardDescription>Ports published on this machine. Anyone on your network can open them.</CardDescription>
        </CardHeader>
        <CardContent>
          {published.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              No ports are published. Add <code className="font-mono text-xs">ports:</code> to a service in the Advanced tab to reach it from your network.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {published.map(({ row, port }) => {
                const host = port.hostIp && port.hostIp !== "0.0.0.0" && port.hostIp !== "::" ? port.hostIp : hostname || "localhost";
                const url = `http://${host.includes(":") ? `[${host}]` : host}:${port.host}`;
                return (
                  <ContextMenuTarget
                    key={`${row.key}-${port.host}-${port.protocol}`}
                    label={`${row.service} ${port.host}`}
                    items={[
                      { label: "Copy address", icon: Copy, onSelect: () => void copyText(`${host}:${port.host}`) },
                      port.protocol === "tcp" ? { label: "Copy URL", icon: Copy, onSelect: () => void copyText(url) } : null,
                    ]}
                  >
                    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2" data-testid={`domains-port-${port.host}`}>
                      <div className="min-w-0">
                        <p className="font-mono text-sm">
                          {host}:{port.host}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {row.service} on container port {port.container}/{port.protocol}
                        </p>
                      </div>
                      {port.protocol === "tcp" ? (
                        <Button asChild variant="ghost" size="sm" className="max-md:h-11">
                          <a href={url} target="_blank" rel="noreferrer noopener">
                            <External size={14} aria-hidden />
                            Open
                          </a>
                        </Button>
                      ) : null}
                    </li>
                  </ContextMenuTarget>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </TabBody>
  );
}
