import type { ModuleAdapter } from "./common";

export interface TailscaleConfig {
  /** `local-socket` talks to tailscaled's LocalAPI; `api` uses the control-plane HTTP API. */
  mode: "local-socket" | "api";
  socketPath?: string;
  apiKey?: string;
  tailnet?: string;
}

export interface TailscaleDevice {
  id: string;
  hostname: string;
  /** Tailscale IPv4/IPv6 addresses. */
  addresses: string[];
  os: string;
  online: boolean;
  lastSeen: string;
  tags: string[];
  /** True for the node Home is running on. */
  isSelf: boolean;
}

export interface TailnetStatus {
  backendState: "NoState" | "NeedsLogin" | "NeedsMachineAuth" | "Stopped" | "Starting" | "Running";
  tailnetName?: string;
  magicDnsSuffix?: string;
  self?: TailscaleDevice;
  peerCount: number;
}

export interface ServeConfig {
  port: number;
  /** Local target, e.g. "http://127.0.0.1:3000". */
  target: string;
  /** Expose publicly via Tailscale Funnel instead of tailnet-only. */
  funnel: boolean;
}

export interface TailscaleAdapter extends ModuleAdapter<TailscaleConfig> {
  status(): Promise<TailnetStatus>;
  listDevices(): Promise<TailscaleDevice[]>;
  getServeConfig(): Promise<ServeConfig[]>;
  serve(cfg: ServeConfig): Promise<void>;
  unserve(port: number): Promise<void>;
}
