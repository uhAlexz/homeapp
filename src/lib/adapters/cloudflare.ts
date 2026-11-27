import type { ModuleAdapter } from "./common";

export interface CloudflareConfig {
  apiToken: string;
  accountId: string;
  defaultZoneId?: string;
}

export interface Zone {
  id: string;
  name: string;
  status: "active" | "pending" | "initializing" | "moved" | "deleted" | "deactivated";
  paused: boolean;
}

export type DnsRecordType = "A" | "AAAA" | "CNAME" | "TXT" | "MX" | "SRV" | "CAA";

export interface DnsRecord {
  id: string;
  zoneId: string;
  type: DnsRecordType;
  name: string;
  content: string;
  /** Seconds; 1 means "automatic" in Cloudflare. */
  ttl: number;
  proxied: boolean;
  comment?: string;
}

/** Upsert payload; when `id` is set the record is updated, otherwise matched by type+name or created. */
export type DnsRecordInput = Omit<DnsRecord, "id" | "zoneId"> & { id?: string };

export type TunnelStatus = "healthy" | "degraded" | "down" | "inactive";

export interface TunnelConnection {
  id: string;
  coloName: string;
  openedAt: string;
  originIp?: string;
}

export interface Tunnel {
  id: string;
  name: string;
  status: TunnelStatus;
  createdAt: string;
  connections: TunnelConnection[];
}

export interface TunnelIngressRule {
  hostname: string;
  /** Origin service, e.g. "http://localhost:8096". */
  service: string;
  path?: string;
}

export interface OneClickTunnelRequest {
  projectId: string;
  hostname: string;
  service: string;
  zoneId: string;
}

export interface OneClickTunnelResult {
  tunnel: Tunnel;
  dnsRecord: DnsRecord;
  /** Token for running `cloudflared tunnel run --token <token>`. Secret. */
  connectorToken: string;
}

export interface CloudflareAdapter extends ModuleAdapter<CloudflareConfig> {
  listZones(): Promise<Zone[]>;
  listDnsRecords(zoneId: string): Promise<DnsRecord[]>;
  upsertDnsRecord(zoneId: string, input: DnsRecordInput): Promise<DnsRecord>;
  deleteDnsRecord(zoneId: string, id: string): Promise<void>;
  listTunnels(): Promise<Tunnel[]>;
  createTunnel(name: string): Promise<Tunnel>;
  configureTunnelIngress(tunnelId: string, rules: TunnelIngressRule[]): Promise<void>;
  deleteTunnel(id: string): Promise<void>;
  /** Creates tunnel + ingress + proxied CNAME in one step. */
  exposeProject(req: OneClickTunnelRequest): Promise<OneClickTunnelResult>;
}
