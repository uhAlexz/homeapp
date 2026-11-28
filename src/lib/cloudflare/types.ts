/**
 * Client-safe shapes for the Cloudflare module page (/modules/cloudflare).
 * No server imports here — the API routes and the module's client components
 * both use these.
 */

/** One connected (or broken) Cloudflare integration, for the connection card. */
export interface CloudflareIntegrationView {
  id: string;
  name: string;
  /** "connected" = the token just answered the API; "error" = saved but failing. */
  state: "connected" | "error";
  /** Account name/email the token belongs to, when known. */
  accountLabel: string | null;
  accountId: string | null;
  /** The tunnel the domains engine recorded on the account JSON, when it created one. */
  tunnelId: string | null;
  tunnelName: string | null;
  /** Zones visible to the token; null when they couldn't be counted. */
  zones: number | null;
  /** Live error message when state is "error". */
  error: string | null;
}

export interface CloudflareStatusResponse {
  integrations: CloudflareIntegrationView[];
}

/** A DNS zone, tagged with the integration that can see it. */
export interface CloudflareZoneView {
  id: string;
  name: string;
  /** Cloudflare's zone status ("active", "pending", …); null when unknown. */
  status: string | null;
  /** Paused zones stop answering DNS. */
  paused: boolean;
  integrationId: string;
  integrationName: string;
}

export interface CloudflareZonesResponse {
  zones: CloudflareZoneView[];
}

/** A domain row routed through a tunnel (matched via its ingress hostnames). */
export interface CloudflareTunnelDomain {
  id: string;
  hostname: string | null;
  status: string;
  /** Owning project, for deep links to its Domains tab; null when the stack is gone. */
  projectSlug: string | null;
  projectName: string | null;
}

export interface CloudflareTunnelView {
  id: string;
  name: string;
  /** Cloudflare's status ("healthy", "degraded", "down", "inactive"); null when unknown. */
  status: string | null;
  /** Live cloudflared connections. 0 = the connector isn't running. */
  connections: number;
  integrationId: string;
  integrationName: string;
  /** This tunnel is the one recorded on the integration — Home created it and runs a connector for it. */
  managedByHome: boolean;
  /** Home domains whose hostname is routed by this tunnel. */
  domains: CloudflareTunnelDomain[];
}

export interface CloudflareTunnelsResponse {
  tunnels: CloudflareTunnelView[];
}

export interface CloudflareRecordView {
  id: string;
  type: string;
  name: string;
  content: string;
  /** Seconds; 1 = automatic. null when Cloudflare didn't report one. */
  ttl: number | null;
  proxied: boolean;
  /** Carries the "Managed by Home" comment — the domains engine owns it. */
  managed: boolean;
  comment: string | null;
}

export interface CloudflareRecordsResponse {
  records: CloudflareRecordView[];
}

/** Response of POST /api/cloudflare/zones/[zoneId]/records. */
export interface CloudflareRecordMutationResponse {
  record: CloudflareRecordView;
  /** True when a new record was created; false when an existing one was updated. */
  created: boolean;
}
