"use client";

import Link from "next/link";
import { useCallback, useEffect } from "react";
import { External, Info, Link as LinkIcon, Monitor, Network, Plus } from "@/components/icons";
import { ProviderLogo } from "@/components/integrations/provider-logo";
import { connectHref } from "@/components/integrations/providers";
import { ErrorPanel, TabSkeleton, formatRelative, useApiGet, useNow } from "@/components/project/tabs/tab-shared";
import { CopyButton, EmptyState } from "@/components/projects/parts";
import { StatusDot } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type {
  TailscaleDeviceView,
  TailscaleDevicesResponse,
  TailscaleDomainRef,
  TailscaleIntegrationStatus,
  TailscaleServeResponse,
  TailscaleStatusResponse,
} from "@/lib/tailscale/types";

const CONNECT_HREF = connectHref("tailscale");
const CONTROL_H = "h-9 max-md:h-11";

const OS_LABELS: Record<string, string> = {
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
  ios: "iOS",
  android: "Android",
  tvos: "tvOS",
  freebsd: "FreeBSD",
  openbsd: "OpenBSD",
};

function osLabel(os: string | null): string {
  if (!os) return "—";
  return OS_LABELS[os.toLowerCase()] ?? os;
}

/**
 * Tailscale module view: one connection card per integration, this device,
 * the tailnet peer list and the live `tailscale serve` entries correlated
 * with Home domains. Polls slowly — peer online state drifts.
 */
export function TailscaleView() {
  const statusQ = useApiGet<TailscaleStatusResponse>("/api/tailscale/status");
  const devicesQ = useApiGet<TailscaleDevicesResponse>("/api/tailscale/devices");
  const serveQ = useApiGet<TailscaleServeResponse>("/api/tailscale/serve");
  const now = useNow();
  const { reload: reloadStatus } = statusQ;
  const { reload: reloadDevices } = devicesQ;
  const { reload: reloadServe } = serveQ;

  const reloadAll = useCallback(async () => {
    await Promise.all([reloadStatus(), reloadDevices(), reloadServe()]);
  }, [reloadStatus, reloadDevices, reloadServe]);

  useEffect(() => {
    const t = window.setInterval(() => {
      if (!document.hidden) void reloadAll();
    }, 30_000);
    return () => window.clearInterval(t);
  }, [reloadAll]);

  const integrations = statusQ.data?.integrations ?? null;

  if (integrations === null && statusQ.error) {
    return (
      <ErrorPanel
        title="Couldn't load Tailscale"
        error={statusQ.error}
        onRetry={() => void reloadAll()}
        testId="ts-error"
      />
    );
  }

  if (integrations === null) {
    return <TabSkeleton cards={3} label="Loading Tailscale" />;
  }

  if (integrations.length === 0) {
    return (
      <EmptyState
        icon={Network}
        title="Connect Tailscale"
        description="See every device on your tailnet, find this machine's Tailscale address and share projects privately over Tailscale Serve."
        action={
          <Button asChild className={CONTROL_H} data-testid="ts-connect">
            <Link href={CONNECT_HREF}>
              <LinkIcon size={16} aria-hidden />
              Connect Tailscale
            </Link>
          </Button>
        }
      />
    );
  }

  // Socket integrations share the machine's tailscaled — the first one covers it.
  const self = integrations.find((i) => i.mode === "socket" && i.self)?.self ?? null;
  const devices = devicesQ.data?.integrations.find((i) => i.mode === "socket") ?? null;
  const devicesNote = devicesQ.data?.integrations.find((i) => i.mode !== "socket") ?? null;
  const serve = serveQ.data ?? null;
  const apikeyOnly = integrations.every((i) => i.mode === "apikey");

  return (
    <div className="space-y-4">
      {integrations.map((i) => (
        <ConnectionCard key={i.id} integration={i} />
      ))}
      {self ? <ThisDeviceCard self={self} /> : null}
      <DevicesCard
        devices={devices}
        apikeyOnly={apikeyOnly}
        apikeyNote={devicesNote?.hint ?? null}
        error={devicesQ.error}
        loading={devicesQ.loading && !devicesQ.data}
        now={now}
      />
      <SharedAppsCard serve={serve} apikeyOnly={apikeyOnly} error={serveQ.error} loading={serveQ.loading && !serveQ.data} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

function StateBadge({ state }: { state: "connected" | "error" }) {
  if (state === "connected") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm" data-state="connected">
        <StatusDot status="running" label="Connected" />
        Connected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-sm" data-state="error">
      <StatusDot status="degraded" label="Needs attention" />
      Needs attention
    </span>
  );
}

function ConnectionCard({ integration: i }: { integration: TailscaleIntegrationStatus }) {
  const connected = i.state === "connected";
  const socket = i.mode === "socket";
  return (
    <Card size="sm" data-testid={`ts-connection-${i.id}`}>
      <CardHeader>
        <CardTitle className="flex min-w-0 items-center gap-2">
          <ProviderLogo kind="tailscale" size="sm" />
          <span className="truncate">{i.name}</span>
        </CardTitle>
        <CardDescription>
          {socket ? "This machine's tailscaled socket — can share apps and see devices." : "Tailscale control-plane API key — status only."}
        </CardDescription>
        <CardAction>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="font-normal text-muted-foreground">
              {socket ? "Socket" : "API key"}
            </Badge>
            <StateBadge state={i.state} />
          </div>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-1.5 text-sm">
        {i.error ? <p className="text-destructive">{i.error}</p> : null}
        {i.hint ? <p className="text-muted-foreground">{i.hint}</p> : null}
        {connected && socket ? (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
            {i.tailnet ? (
              <span>
                Tailnet <span className="font-medium text-foreground">{i.tailnet}</span>
              </span>
            ) : null}
            {i.self?.dnsName ? (
              <span>
                This device is <span className="font-mono text-xs">{i.self.dnsName}</span>
              </span>
            ) : null}
            {i.peerCount !== null ? <span>{i.peerCount === 0 ? "No other devices" : `${i.peerCount} other ${i.peerCount === 1 ? "device" : "devices"}`}</span> : null}
          </div>
        ) : null}
        {connected && !socket ? (
          <p className="text-muted-foreground">
            Connected with an API key{i.deviceCount !== null ? ` — ${i.deviceCount} ${i.deviceCount === 1 ? "device" : "devices"} seen at the last check` : ""}.
            Devices and Serve need the local socket.
          </p>
        ) : null}
      </CardContent>
      {!connected || !socket ? (
        <CardFooter className="flex-wrap justify-end gap-2">
          <Button asChild variant="outline" size="sm" className="max-md:h-11" data-testid="ts-fix-connection">
            <Link href={CONNECT_HREF}>
              <LinkIcon size={14} aria-hidden />
              {!connected ? "Fix connection" : "Switch to socket mode"}
            </Link>
          </Button>
        </CardFooter>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// This device
// ---------------------------------------------------------------------------

function ThisDeviceCard({ self }: { self: TailscaleDeviceView }) {
  return (
    <Card size="sm" data-testid="ts-this-device">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Monitor size={16} aria-hidden />
          This device
        </CardTitle>
        <CardDescription>How your other devices reach this machine.</CardDescription>
        {self.online !== null ? (
          <CardAction>
            <span className="inline-flex items-center gap-1.5 text-sm">
              <StatusDot status={self.online ? "running" : "stopped"} label={self.online ? "Online" : "Offline"} />
              {self.online ? "Online" : "Offline"}
            </span>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Hostname</dt>
            <dd className="truncate font-medium">{self.hostname ?? "—"}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">OS</dt>
            <dd>{osLabel(self.os)}</dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-xs text-muted-foreground">Tailscale name</dt>
            <dd className="flex min-w-0 items-center gap-1">
              <span className="truncate font-mono text-[13px]">{self.dnsName ?? "—"}</span>
              {self.dnsName ? <CopyButton value={self.dnsName} label="Copy Tailscale name" /> : null}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-xs text-muted-foreground">Tailscale IPs</dt>
            <dd className="space-y-1">
              {self.addresses.length > 0 ? (
                self.addresses.map((a) => (
                  <div key={a} className="flex min-w-0 items-center gap-1">
                    <span className="truncate font-mono text-[13px]" data-testid="ts-self-address">{a}</span>
                    <CopyButton value={a} label={`Copy ${a}`} />
                  </div>
                ))
              ) : (
                <span className="text-muted-foreground">None reported</span>
              )}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

function DeviceRow({ device, now }: { device: TailscaleDeviceView; now: number }) {
  const online = device.online === true;
  return (
    <TableRow data-testid={`ts-device-${device.hostname ?? device.dnsName ?? "unknown"}`}>
      <TableCell className="align-top">
        <div className="flex items-center gap-2">
          {device.online !== null ? (
            <StatusDot status={online ? "running" : "stopped"} label={online ? "Online" : "Offline"} />
          ) : null}
          <span className="font-medium">{device.hostname ?? device.dnsName ?? "Unknown"}</span>
        </div>
        {device.dnsName ? <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{device.dnsName}</p> : null}
      </TableCell>
      <TableCell className="align-top">
        {device.addresses.length > 0 ? (
          <span className="font-mono text-xs">
            {device.addresses[0]}
            {device.addresses.length > 1 ? <span className="text-muted-foreground"> +{device.addresses.length - 1}</span> : null}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="align-top">{osLabel(device.os)}</TableCell>
      <TableCell className="align-top text-muted-foreground">
        {online ? (
          "Online now"
        ) : device.lastSeen ? (
          <time dateTime={device.lastSeen} suppressHydrationWarning>
            {formatRelative(device.lastSeen, now)}
          </time>
        ) : (
          "—"
        )}
      </TableCell>
    </TableRow>
  );
}

function DevicesCard({
  devices,
  apikeyOnly,
  apikeyNote,
  error,
  loading,
  now,
}: {
  devices: TailscaleDevicesResponse["integrations"][number] | null;
  apikeyOnly: boolean;
  apikeyNote: string | null;
  error: { message: string; hint?: string } | null;
  loading: boolean;
  now: number;
}) {
  return (
    <Card size="sm" data-testid="ts-devices">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Network size={16} aria-hidden />
          Devices
        </CardTitle>
        <CardDescription>Other devices on the tailnet, as this machine sees them.</CardDescription>
        {devices?.state === "ok" ? (
          <CardAction>
            <Badge variant="outline" className="font-normal text-muted-foreground">
              {devices.peers.length === 0 ? "No peers" : `${devices.peers.length} ${devices.peers.length === 1 ? "peer" : "peers"}`}
            </Badge>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="space-y-2" aria-busy="true">
            <span className="sr-only">Loading devices</span>
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : error && !devices ? (
          <p className="text-sm text-destructive" data-testid="ts-devices-error">{error.message}</p>
        ) : devices?.state === "ok" && devices.peers.length > 0 ? (
          <div className="overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Device</TableHead>
                  <TableHead>Address</TableHead>
                  <TableHead>OS</TableHead>
                  <TableHead className="w-36">Last seen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {devices.peers.map((p) => (
                  <DeviceRow key={p.dnsName ?? p.hostname ?? p.addresses[0] ?? "peer"} device={p} now={now} />
                ))}
              </TableBody>
            </Table>
          </div>
        ) : devices?.state === "ok" ? (
          <p className="text-sm text-muted-foreground">No other devices on this tailnet yet — this machine is the only one.</p>
        ) : devices?.state === "unavailable" ? (
          <div className="space-y-1">
            <p className="text-sm text-destructive">{devices.error ?? "Devices aren't available right now."}</p>
            {devices.hint ? <p className="text-sm text-muted-foreground">{devices.hint}</p> : null}
          </div>
        ) : (
          <div className="space-y-1" data-testid="ts-devices-unsupported">
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Info size={16} aria-hidden className="mt-0.5 shrink-0" />
              {apikeyOnly || apikeyNote
                ? "This connection uses an API key, which can only report status. Reconnect Tailscale in socket mode to see devices."
                : "Devices aren't available."}
            </p>
            {apikeyOnly ? (
              <Button asChild variant="outline" size="sm" className="max-md:h-11">
                <Link href={CONNECT_HREF}>
                  <LinkIcon size={14} aria-hidden />
                  Switch to socket mode
                </Link>
              </Button>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Shared apps (serve entries)
// ---------------------------------------------------------------------------

/** "Project › stack" linking to the project's Domains tab. */
function SharedByLink({ domain }: { domain: TailscaleDomainRef }) {
  return (
    <Link
      href={domain.projectSlug ? `/projects/${domain.projectSlug}/domains` : "/projects"}
      className="text-foreground underline-offset-4 hover:underline"
    >
      {domain.projectName ?? "A project"}
      {domain.stackName ? ` › ${domain.stackName}` : ""}
    </Link>
  );
}

function SharedAppsCard({
  serve,
  apikeyOnly,
  error,
  loading,
}: {
  serve: TailscaleServeResponse | null;
  apikeyOnly: boolean;
  error: { message: string; hint?: string } | null;
  loading: boolean;
}) {
  // Merge live entries across socket integrations, deduped by host:port:path.
  const entries = new Map<string, TailscaleServeResponse["integrations"][number]["entries"][number]>();
  let firstError: { error: string | null; hint: string | null } | null = null;
  for (const i of serve?.integrations ?? []) {
    if (i.state === "unavailable" && !firstError) firstError = i;
    for (const e of i.entries) {
      const key = `${e.host}:${e.port}${e.path}`;
      if (!entries.has(key)) entries.set(key, e);
    }
  }
  const live = [...entries.values()];
  const managedHosts = new Set(live.filter((e) => e.domain).map((e) => e.domain!.id));
  // Home domains with no live serve entry — pending, broken or pointing elsewhere.
  const stale = (serve?.domains ?? []).filter((d) => !d.live && !managedHosts.has(d.id));

  return (
    <Card size="sm" data-testid="ts-shared">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <External size={16} aria-hidden />
          Shared apps
        </CardTitle>
        <CardDescription>
          <span className="font-mono text-xs">tailscale serve</span> entries on this machine — HTTPS on your tailnet.
        </CardDescription>
        <CardAction>
          <Button asChild variant="outline" size="sm" className="max-md:h-11" data-testid="ts-share">
            <Link href="/projects">
              <Plus size={14} aria-hidden />
              Share a project
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="space-y-2" aria-busy="true">
            <span className="sr-only">Loading shared apps</span>
            {Array.from({ length: 2 }, (_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : error && !serve ? (
          <p className="text-sm text-destructive" data-testid="ts-serve-error">{error.message}</p>
        ) : apikeyOnly ? (
          <p className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="ts-serve-unsupported">
            <Info size={16} aria-hidden className="mt-0.5 shrink-0" />
            Sharing apps needs the local tailscaled socket — an API key can only read status.
          </p>
        ) : firstError ? (
          <div className="space-y-1">
            <p className="text-sm text-destructive">{firstError.error ?? "The serve config isn't available right now."}</p>
            {firstError.hint ? <p className="text-sm text-muted-foreground">{firstError.hint}</p> : null}
          </div>
        ) : live.length === 0 && stale.length === 0 ? (
          <EmptyState
            icon={External}
            title="Nothing shared yet"
            description="Open a project, go to its Domains tab and pick Tailscale Serve — the app gets an HTTPS address on your tailnet."
          />
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Address</TableHead>
                  <TableHead>Forwards to</TableHead>
                  <TableHead className="w-44">Shared by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {live.map((e) => {
                  const href = `https://${e.host}${e.port === 443 ? "" : `:${e.port}`}${e.path === "/" ? "" : e.path}`;
                  const d = e.domain;
                  return (
                    <TableRow key={`${e.host}:${e.port}${e.path}`} data-testid={`ts-serve-${e.host}${e.path}`}>
                      <TableCell className="align-top">
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-[13px] text-foreground underline-offset-4 hover:underline"
                        >
                          {e.host}
                          {e.port === 443 ? "" : `:${e.port}`}
                          {e.path === "/" ? "" : e.path}
                        </a>
                        {e.funnel ? (
                          <Badge variant="outline" className="ml-2 border-status-warning/40 font-normal text-status-warning">
                            Funnel
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="align-top">
                        <span className="font-mono text-xs">{e.proxy}</span>
                      </TableCell>
                      <TableCell className="align-top text-muted-foreground">
                        {d ? <SharedByLink domain={d} /> : "Set up outside Home"}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {stale.map((d) => (
                  <TableRow key={d.id} data-testid={`ts-stale-${d.id}`} className="text-muted-foreground">
                    <TableCell className="align-top">
                      <span className="font-mono text-[13px]">
                        {d.hostname ?? "—"}
                        {d.path ?? ""}
                      </span>
                      <Badge variant="outline" className="ml-2 font-normal text-muted-foreground">
                        {d.status === "pending" ? "Waiting" : "Not live"}
                      </Badge>
                    </TableCell>
                    <TableCell className="align-top">
                      <span className="font-mono text-xs">
                        {d.hostPort ? `http://127.0.0.1:${d.hostPort}` : "—"}
                      </span>
                      {d.lastError ? <p className="mt-0.5 text-xs">{d.lastError}</p> : null}
                    </TableCell>
                    <TableCell className="align-top">
                      <SharedByLink domain={d} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
