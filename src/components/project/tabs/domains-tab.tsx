"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { ContextMenuTarget, copyText } from "@/components/context-menu";
import {
  Cloud,
  Copy,
  External,
  Link as LinkIcon,
  Network,
  Plus,
  type IconComponent,
} from "@/components/icons";
import { useProject } from "@/components/project/project-context";
import { deploymentHref } from "@/components/project/shared";
import { ActionTooltip, EmptyState, Spinner } from "@/components/projects/parts";
import { StatusDot } from "@/components/status-dot";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api-client";
import { portKey, usedHostPorts } from "@/lib/compose/ports";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { ContainerSummary } from "@/lib/docker/types";
import type { DomainProvider, DomainProvidersStatus, DomainView, ProjectDomainsResponse } from "@/lib/domains/types";
import type { StackCompose } from "@/lib/stacks/service";
import { DomainsDialog, providerDisabledReason, type DomainServiceOption } from "./domains-dialog";
import { DomainsTable, domainLabel } from "./domains-table";
import { ErrorPanel, TabBody, toastApiError, useApiGet } from "./tab-shared";

interface PortInfo {
  container: number;
  host?: number;
  protocol: "tcp" | "udp";
  hostIp?: string;
}

interface ServiceRow {
  key: string;
  stackId: string | null;
  stackName: string;
  managed: boolean;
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

// ---------------------------------------------------------------------------
// Provider cards
// ---------------------------------------------------------------------------

function ProviderStatusBadge({ state }: { state: "connected" | "error" | "none" }) {
  if (state === "connected") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm" data-state="connected">
        <StatusDot status="running" label="Connected" />
        Connected
      </span>
    );
  }
  if (state === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm" data-state="error">
        <StatusDot status="degraded" label="Needs attention" />
        Needs attention
      </span>
    );
  }
  return (
    <span className="text-sm text-muted-foreground" data-state="disconnected">
      Not connected
    </span>
  );
}

function ConnectorLine({ running }: { running: boolean | null }) {
  if (running === null) {
    return <p className="text-xs text-muted-foreground">Checking the tunnel connector…</p>;
  }
  return (
    <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <StatusDot status={running ? "running" : "stopped"} label={running ? "Running" : "Stopped"} />
      {running ? "Connector running" : "Connector stopped — domains won't answer until it starts"}
    </p>
  );
}

function ProviderCard({
  kind,
  providers,
  loading,
  onAdd,
}: {
  kind: "cloudflare" | "tailscale";
  providers: DomainProvidersStatus | null;
  loading: boolean;
  onAdd: () => void;
}) {
  const meta: Record<"cloudflare" | "tailscale", { title: string; icon: IconComponent; description: string }> = {
    cloudflare: {
      title: "Cloudflare Tunnel",
      icon: Cloud,
      description: "Public HTTPS hostnames on your Cloudflare domain. No open ports, no public IP needed.",
    },
    tailscale: {
      title: "Tailscale Serve",
      icon: Network,
      description: "HTTPS on your tailnet (machine.tail-abc.ts.net). Only your devices can reach it.",
    },
  };
  const m = meta[kind];
  const Icon = m.icon;
  const status = providers?.[kind] ?? null;
  const state = status?.state ?? "none";
  const reason = providers ? providerDisabledReason(providers, kind) : loading ? "Loading…" : "Couldn't check the connection.";
  const connectHref = `/settings/integrations?connect=${kind}`;

  return (
    <Card size="sm" data-testid={`domains-provider-${kind}`}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
            <Icon size={16} aria-hidden />
          </span>
          {m.title}
        </CardTitle>
        <CardDescription>{m.description}</CardDescription>
        <CardAction>
          {loading ? <Skeleton className="h-5 w-20" /> : <ProviderStatusBadge state={state} />}
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-1.5 text-sm">
        {status && state === "connected" ? (
          <>
            <p className="text-muted-foreground">
              Using {status.name}
              {kind === "cloudflare" && "accountLabel" in status && status.accountLabel ? ` (${status.accountLabel})` : ""}.
            </p>
            {kind === "cloudflare" && "tunnelName" in status && status.tunnelName ? (
              <p className="text-xs text-muted-foreground">
                Tunnel <span className="font-mono">{status.tunnelName}</span>
              </p>
            ) : null}
            {kind === "cloudflare" && "connectorRunning" in status ? <ConnectorLine running={status.connectorRunning} /> : null}
            {kind === "tailscale" && "dnsName" in status && status.dnsName ? (
              <p className="text-xs text-muted-foreground">
                Serves <span className="font-mono">https://{status.dnsName}</span>
              </p>
            ) : null}
            {kind === "tailscale" && "mode" in status && status.mode === "apikey" ? (
              <p className="text-xs text-muted-foreground">
                Connected with an API key, which can&apos;t manage Serve — reconnect it in socket mode.
              </p>
            ) : null}
          </>
        ) : state === "error" ? (
          <p className="text-muted-foreground">The saved credentials stopped working — reconnect to manage domains.</p>
        ) : !loading ? (
          <p className="text-muted-foreground">Connect your account first; this project&apos;s domains will use it.</p>
        ) : null}
      </CardContent>
      <CardFooter className="flex-wrap justify-end gap-2">
        {state !== "connected" && !loading ? (
          <Button asChild variant="outline" size="sm" className="max-md:h-11" data-testid={`domains-connect-${kind}`}>
            <Link href={connectHref}>
              <LinkIcon size={14} aria-hidden />
              {state === "error" ? "Fix connection" : "Connect"}
            </Link>
          </Button>
        ) : kind === "tailscale" && status && "mode" in status && status.mode === "apikey" ? (
          <Button asChild variant="outline" size="sm" className="max-md:h-11" data-testid={`domains-connect-${kind}`}>
            <Link href={connectHref}>
              <LinkIcon size={14} aria-hidden />
              Switch to socket mode
            </Link>
          </Button>
        ) : null}
        <ActionTooltip reason={reason}>
          {(describedBy) => (
            <Button
              size="sm"
              className="max-md:h-11"
              disabled={reason !== null}
              aria-describedby={describedBy}
              onClick={onAdd}
              data-testid={`domains-add-${kind}`}
            >
              <Plus size={14} aria-hidden />
              Add domain
            </Button>
          )}
        </ActionTooltip>
      </CardFooter>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Remove confirmation copy (per provider)
// ---------------------------------------------------------------------------

function removeCopy(d: DomainView, stackManaged: boolean): { title: string; body: string; action: string } {
  const label = domainLabel(d);
  if (d.provider === "cloudflare") {
    return {
      title: `Remove ${label}?`,
      body: "Home deletes its DNS record and stops the tunnel routing it. The tunnel connector keeps running for the other domains.",
      action: "Remove domain",
    };
  }
  if (d.provider === "tailscale") {
    return {
      title: `Remove ${label}?`,
      body: `Home removes the Tailscale serve entry. Port ${d.hostPort} stays published on ${d.stackName ?? "the stack"} — remove it from the compose file if you don't need it.`,
      action: "Remove domain",
    };
  }
  if (!stackManaged) {
    return {
      title: `Remove port ${d.hostPort}?`,
      body: "This stack's compose file isn't managed by Home, so the port stays published — remove the ports: entry yourself. The domain row is deleted.",
      action: "Remove domain",
    };
  }
  return {
    title: `Unpublish port ${d.hostPort}?`,
    body: `Home removes ${d.hostPort}:${d.containerPort} from ${d.stackName ?? "the stack"}'s compose file and redeploys it. The domain row is deleted.`,
    action: "Unpublish port",
  };
}

// ---------------------------------------------------------------------------
// Tab
// ---------------------------------------------------------------------------

export function DomainsTab() {
  const { detail } = useProject();
  const { project, stacks } = detail;
  const containers = useMemo(() => detail.group?.containers ?? [], [detail.group]);
  const hostname = useHostname();
  const router = useRouter();
  const declared = useDeclaredServices(stacks.filter((s) => s.composePath).map((s) => s.id));

  const domainsQ = useApiGet<ProjectDomainsResponse>(`/api/projects/${encodeURIComponent(project.id)}/domains`);
  const providers = domainsQ.data?.providers ?? null;
  const domains = useMemo(() => domainsQ.data?.domains ?? [], [domainsQ.data]);

  const [dialog, setDialog] = useState<{ open: boolean; provider?: DomainProvider; domain: DomainView | null }>({
    open: false,
    domain: null,
  });
  const [confirmRemove, setConfirmRemove] = useState<DomainView | null>(null);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState<Record<string, "check" | undefined>>({});
  /** Domains waiting on a redeploy: domain id → deployment id we poll, then auto-check once. */
  const [watched, setWatched] = useState<Record<string, string>>({});

  // ----- Services per stack: running containers first, then declared-without-container. -----
  const rows: ServiceRow[] = [];
  for (const s of stacks) {
    const mine = containers.filter((c) => c.composeProject === s.composeProject);
    for (const c of mine) {
      rows.push({
        key: c.id,
        stackId: s.id,
        stackName: s.name,
        managed: s.managed,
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
        stackId: s.id,
        stackName: s.name,
        managed: s.managed,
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
      stackId: null,
      stackName: "Other containers",
      managed: false,
      service: c.composeService ?? c.name,
      container: c,
      ports: (c.ports ?? []).map((p) => ({ container: p.privatePort, host: p.publicPort, protocol: p.type, hostIp: p.ip })),
      declared: false,
    });
  }

  /** One option per (stack, service) the dialog can target; merges container + declared rows. */
  const serviceOptionMap = new Map<string, DomainServiceOption>();
  for (const r of rows) {
    if (r.stackId === null) continue;
    const key = `${r.stackId}/${r.service}`;
    let opt = serviceOptionMap.get(key);
    if (!opt) {
      opt = { stackId: r.stackId, stackName: r.stackName, managed: r.managed, service: r.service, containerName: null, ports: [] };
      serviceOptionMap.set(key, opt);
    }
    if (!opt.containerName && r.container) opt.containerName = r.container.name;
    for (const p of r.ports) {
      if (!opt.ports.some((x) => x.container === p.container && x.protocol === p.protocol)) opt.ports.push(p);
    }
  }
  const serviceOptions = [...serviceOptionMap.values()];

  /** Host ports taken on this machine (container publishes + existing domains). */
  const usedPorts = useMemo(() => {
    const used = usedHostPorts([{ containers }]);
    for (const d of domains) {
      if (d.hostPort) used.set(portKey(d.hostPort, "tcp"), "a domain");
    }
    return used;
  }, [containers, domains]);

  const published = rows
    .filter((r) => r.container)
    .flatMap((r) => r.ports.filter((p) => p.host).map((p) => ({ row: r, port: p })));
  const multiStack = stacks.length > 1 || rows.some((r) => r.stackId === null);
  const anyPending = domains.some((d) => d.status === "pending") || Object.keys(watched).length > 0;

  // Poll: faster while a domain is pending a redeploy (or a watched deployment runs), slow otherwise.
  useEffect(() => {
    const t = window.setInterval(() => {
      if (document.hidden) return;
      void onTick();
    }, anyPending ? 5_000 : 30_000);
    return () => window.clearInterval(t);
  });

  async function onTick() {
    // Watch the deployments of domains this tab just created/edited; check once they finish.
    for (const [domainId, deploymentId] of Object.entries(watched)) {
      const out = await apiFetch<{ deployment: DeploymentView }>(
        `/api/deployments/${encodeURIComponent(deploymentId)}`,
      );
      // Deployment gone or unreachable: stop watching (the user can still Check manually).
      if (!out.ok) {
        setWatched((w) => {
          const next = { ...w };
          delete next[domainId];
          return next;
        });
        continue;
      }
      const status = out.data.deployment.status;
      if (status === "queued" || status === "running") continue;
      setWatched((w) => {
        const next = { ...w };
        delete next[domainId];
        return next;
      });
      const d = domains.find((x) => x.id === domainId);
      if (d) await check(d);
    }
    await domainsQ.reload();
  }

  async function check(d: DomainView) {
    setBusy((b) => ({ ...b, [d.id]: "check" }));
    const out = await apiFetch<{ domain: DomainView; checks: Record<string, boolean | null> }>(
      `/api/domains/${encodeURIComponent(d.id)}/check`,
      { method: "POST" },
    );
    setBusy((b) => ({ ...b, [d.id]: undefined }));
    if (!out.ok) {
      toastApiError(out, `Couldn't check ${domainLabel(d)}.`);
      return;
    }
    const { domain } = out.data;
    const label = domainLabel(domain);
    if (domain.status === "active") {
      toast.success(`${label} is reachable`);
    } else if (domain.status === "pending") {
      toast.info(`${label} is still waiting`, {
        description: domain.lastError ?? "The redeploy is still running.",
      });
    } else {
      toast.error(`${label} needs attention`, {
        description: domain.lastError ?? "The check couldn't verify it.",
      });
    }
    await domainsQ.reload();
  }

  async function removeDomain() {
    if (!confirmRemove) return;
    setRemoving(true);
    const out = await apiFetch(`/api/domains/${encodeURIComponent(confirmRemove.id)}`, { method: "DELETE" });
    setRemoving(false);
    if (!out.ok) {
      toastApiError(out, `Couldn't remove ${domainLabel(confirmRemove)}.`);
      return;
    }
    toast.success(`Removed ${domainLabel(confirmRemove)}`);
    setWatched((w) => {
      const next = { ...w };
      delete next[confirmRemove.id];
      return next;
    });
    setConfirmRemove(null);
    void domainsQ.reload();
  }

  function onSaved(domain: DomainView, deployment: DeploymentView | null) {
    const label = domainLabel(domain);
    if (deployment) {
      setWatched((w) => ({ ...w, [domain.id]: deployment.id }));
      toast.success(domain.provider === "port" ? `Publishing port ${domain.hostPort}` : `Adding ${label}`, {
        description: "Home is redeploying the stack to publish the port — the domain turns active when it finishes.",
        action: { label: "View deployment", onClick: () => router.push(deploymentHref(project.slug, deployment.id)) },
      });
    } else {
      toast.success(domain.provider === "port" ? `Published port ${domain.hostPort}` : `${label} is live`);
    }
    void domainsQ.reload();
  }

  const openCreate = (provider?: DomainProvider) => setDialog({ open: true, provider, domain: null });
  const stackById = useMemo(() => new Map(stacks.map((s) => [s.id, s])), [stacks]);
  const removeInfo = confirmRemove ? removeCopy(confirmRemove, stackById.get(confirmRemove.stackId)?.managed ?? false) : null;

  return (
    <TabBody>
      <Card size="sm" data-testid="domains-card">
        <CardHeader>
          <CardTitle>Domains</CardTitle>
          <CardDescription>
            Give a service a hostname like <span className="font-mono text-xs">photos.example.com</span> without opening
            ports on your router. Route it through Cloudflare Tunnel (public) or Tailscale Serve (your tailnet only), or
            publish a host port on your network.
          </CardDescription>
          <CardAction>
            <Button size="sm" className="max-md:h-11" onClick={() => openCreate()} data-testid="domains-add">
              <Plus size={14} aria-hidden />
              Add domain
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {domainsQ.error && !domainsQ.data ? (
            <ErrorPanel
              title="Couldn't load domains"
              error={domainsQ.error}
              onRetry={() => void domainsQ.reload()}
              testId="domains-error"
            />
          ) : !domainsQ.data ? (
            <div className="space-y-2" aria-busy="true">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-2/3" />
            </div>
          ) : domains.length === 0 ? (
            <EmptyState
              icon={Cloud}
              title="No domains yet"
              description={
                serviceOptions.length === 0
                  ? "Deploy a stack first — its services and ports show up as domain targets."
                  : "Add one to publish a service through a provider."
              }
              className="py-8"
              action={
                serviceOptions.length > 0 ? (
                  <Button size="sm" className="max-md:h-11" onClick={() => openCreate()} data-testid="domains-add-empty">
                    <Plus size={14} aria-hidden />
                    Add domain
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <DomainsTable
              domains={domains}
              hostname={hostname}
              showStack={multiStack}
              busy={busy}
              onCheck={(d) => void check(d)}
              onEdit={(d) => setDialog({ open: true, provider: d.provider, domain: d })}
              onRemove={setConfirmRemove}
            />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <ProviderCard
          kind="cloudflare"
          providers={providers}
          loading={domainsQ.loading && !domainsQ.data}
          onAdd={() => openCreate("cloudflare")}
        />
        <ProviderCard
          kind="tailscale"
          providers={providers}
          loading={domainsQ.loading && !domainsQ.data}
          onAdd={() => openCreate("tailscale")}
        />
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Services</CardTitle>
          <CardDescription>
            The services of this project&apos;s stacks and the ports they declare — these are the targets a domain can
            point at.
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

      <Card size="sm" data-testid="domains-host-ports">
        <CardHeader>
          <CardTitle>Host ports</CardTitle>
          <CardDescription>Ports published on this machine. Anyone on your network can open them.</CardDescription>
          <CardAction>
            <ActionTooltip reason={providers && !providers.host.detected ? "Home can't reach Docker, so it can't publish ports." : null}>
              {(describedBy) => (
                <Button
                  variant="outline"
                  size="sm"
                  className="max-md:h-11"
                  disabled={providers !== null && !providers.host.detected}
                  aria-describedby={describedBy}
                  onClick={() => openCreate("port")}
                  data-testid="domains-add-port"
                >
                  <Plus size={14} aria-hidden />
                  Publish a port
                </Button>
              )}
            </ActionTooltip>
          </CardAction>
        </CardHeader>
        <CardContent>
          {published.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              No ports are published. Add <code className="font-mono text-xs">ports:</code> to a service in the Advanced
              tab to reach it from your network — or publish one from here.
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

      <DomainsDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        projectId={project.id}
        providers={
          providers ?? {
            cloudflare: {
              state: "none",
              integrationId: null,
              name: null,
              accountLabel: null,
              tunnelId: null,
              tunnelName: null,
              connectorRunning: null,
              zones: [],
            },
            tailscale: { state: "none", integrationId: null, name: null, mode: null, dnsName: null, tailnet: null },
            host: { detected: false, hostname: null },
          }
        }
        services={serviceOptions}
        usedPorts={usedPorts}
        domain={dialog.domain}
        initialProvider={dialog.provider}
        onSaved={onSaved}
      />

      <AlertDialog open={confirmRemove !== null} onOpenChange={(open) => !open && !removing && setConfirmRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{removeInfo?.title}</AlertDialogTitle>
            <AlertDialogDescription>{removeInfo?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removing}
              onClick={(e) => {
                e.preventDefault();
                void removeDomain();
              }}
              data-testid="domain-remove-confirm"
            >
              {removing ? <Spinner /> : null}
              {removeInfo?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TabBody>
  );
}
