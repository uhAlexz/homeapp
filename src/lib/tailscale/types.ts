/**
 * Client-safe shapes shared by the /api/tailscale/* routes and the module page.
 * No server imports here.
 */

/** How an integration talks to Tailscale: the local tailscaled socket or the control-plane API key. */
export type TailscaleMode = "socket" | "apikey";

export interface TailscaleDeviceView {
  hostname: string | null;
  /** MagicDNS name without a trailing dot. */
  dnsName: string | null;
  /** Tailscale IPs. */
  addresses: string[];
  /** OS identifier ("linux", "macos", "windows", "ios", "android"…). */
  os: string | null;
  /** Currently reachable; null when tailscaled didn't say. */
  online: boolean | null;
  /** ISO timestamp of the last sighting (peers only). */
  lastSeen: string | null;
}

/** Per-integration row of GET /api/tailscale/status. */
export interface TailscaleIntegrationStatus {
  id: string;
  name: string;
  mode: TailscaleMode;
  /** "connected" = usable; "error" = saved but not working right now. */
  state: "connected" | "error";
  error: string | null;
  hint: string | null;
  tailnet: string | null;
  /** Socket mode, live from tailscaled. */
  backendState: string | null;
  magicDnsSuffix: string | null;
  /** This machine's tailnet device (socket mode). */
  self: TailscaleDeviceView | null;
  /** Other devices on the tailnet; null when not knowable (API-key mode). */
  peerCount: number | null;
  /** API-key mode: the device count captured when the key was last verified. */
  deviceCount: number | null;
  lastCheckedAt: string | null;
}

export interface TailscaleStatusResponse {
  integrations: TailscaleIntegrationStatus[];
}

/** ok = live data · unavailable = the socket failed · unsupported = API-key mode. */
export type TailscaleQueryState = "ok" | "unavailable" | "unsupported";

export interface TailscaleIntegrationDevices {
  id: string;
  name: string;
  mode: TailscaleMode;
  state: TailscaleQueryState;
  error: string | null;
  hint: string | null;
  self: TailscaleDeviceView | null;
  peers: TailscaleDeviceView[];
}

export interface TailscaleDevicesResponse {
  integrations: TailscaleIntegrationDevices[];
}

/** A Home domain that uses Tailscale Serve, with the data needed to link back to it. */
export interface TailscaleDomainRef {
  id: string;
  hostname: string | null;
  path: string | null;
  status: "pending" | "active" | "error";
  lastError: string | null;
  service: string;
  hostPort: number | null;
  stackName: string | null;
  projectSlug: string | null;
  projectName: string | null;
  /** https://<hostname><path>. */
  url: string | null;
  /** A live serve entry backs this domain. */
  live: boolean;
}

export interface TailscaleServeEntryView {
  /** MagicDNS host the entry listens on. */
  host: string;
  port: number;
  path: string;
  /** Upstream tailscaled proxies to, e.g. "http://127.0.0.1:8080". */
  proxy: string;
  /** Public on the internet (Funnel), not just the tailnet. */
  funnel: boolean;
  /** The Home domain that created this entry, when one matches host+path. */
  domain: TailscaleDomainRef | null;
}

export interface TailscaleIntegrationServe {
  id: string;
  name: string;
  mode: TailscaleMode;
  state: TailscaleQueryState;
  error: string | null;
  hint: string | null;
  entries: TailscaleServeEntryView[];
}

export interface TailscaleServeResponse {
  integrations: TailscaleIntegrationServe[];
  /** Every Home domain using Tailscale Serve, marked live when a serve entry backs it. */
  domains: TailscaleDomainRef[];
}
