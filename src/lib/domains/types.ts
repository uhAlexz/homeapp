/**
 * Client-safe domain shapes shared by the API routes and the Domains tab.
 * No server imports here.
 */

export const DOMAIN_PROVIDER_LABEL = {
  cloudflare: "Cloudflare Tunnel",
  tailscale: "Tailscale Serve",
  port: "Host port",
} as const;

export type DomainProvider = keyof typeof DOMAIN_PROVIDER_LABEL;
export type DomainStatus = "pending" | "active" | "error";

export interface DomainView {
  id: string;
  projectId: string;
  stackId: string;
  stackName: string | null;
  provider: DomainProvider;
  service: string;
  containerPort: number;
  hostname: string | null;
  hostPort: number | null;
  /** Path prefix ("/grafana") or null. */
  path: string | null;
  /** Tailscale only: the entry is public on the internet. null when unknown. */
  funnel: boolean | null;
  integrationId: string | null;
  integrationName: string | null;
  status: DomainStatus;
  lastError: string | null;
  /** Public URL when the server can know it (cloudflare/tailscale); null for host ports. */
  url: string | null;
  /** updatedAt doubles as "last checked" — every status change touches it. */
  createdAt: string;
  updatedAt: string;
}

export interface CloudflareProviderStatus {
  /** "connected" = a usable integration exists; "error" = saved but broken; "none" = not connected. */
  state: "connected" | "error" | "none";
  integrationId: string | null;
  name: string | null;
  accountLabel: string | null;
  /** Persisted in the integration's account JSON after the first tunnel is ensured. */
  tunnelId: string | null;
  tunnelName: string | null;
  /** The home-cloudflared* container is running; null when Docker is unreachable. */
  connectorRunning: boolean | null;
  /** Zones for hostname suggestions; empty when the token can't be read. */
  zones: { id: string; name: string }[];
}

export interface TailscaleProviderStatus {
  state: "connected" | "error" | "none";
  integrationId: string | null;
  name: string | null;
  /** Socket mode can serve; API-key mode can't. */
  mode: "socket" | "apikey" | null;
  dnsName: string | null;
  tailnet: string | null;
}

export interface HostProviderStatus {
  /** Publishing host ports is possible (Docker reachable). */
  detected: boolean;
  /** Always null — the UI uses window.location.hostname. */
  hostname: string | null;
}

export interface DomainProvidersStatus {
  cloudflare: CloudflareProviderStatus;
  tailscale: TailscaleProviderStatus;
  host: HostProviderStatus;
}

export interface ProjectDomainsResponse {
  domains: DomainView[];
  providers: DomainProvidersStatus;
}

/** Body of POST /api/projects/[id]/domains. */
export interface DomainInput {
  stackId: string;
  service: string;
  containerPort: number;
  provider: DomainProvider;
  hostname?: string | null;
  hostPort?: number | null;
  path?: string | null;
  funnel?: boolean;
  integrationId?: string | null;
}

/** Body of PATCH /api/domains/[id]. */
export interface DomainPatch {
  path?: string | null;
  hostPort?: number | null;
  funnel?: boolean;
}

export interface DomainCheckReport {
  /** Per-probe booleans; null = could not check. */
  checks: Record<string, boolean | null>;
}

export interface DeploymentRef {
  id: string;
  status: string;
}
