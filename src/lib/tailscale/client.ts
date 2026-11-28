import http from "node:http";
import { TAILSCALE_SOCKET } from "@/lib/integrations/verify";

/**
 * Tailscale local API (tailscaled LocalAPI over its unix socket) — just the
 * parts Home's Domains feature needs: `/localapi/v0/status` for the machine's
 * DNS name and `/localapi/v0/serve-config` (GET + conditional PUT, ETag /
 * If-Match) for `tailscale serve` entries.
 *
 * Pure w.r.t. I/O: the socket request function is injectable; the demo client
 * (./demo.ts) implements the same `TailscaleClient` interface.
 */

export { TAILSCALE_SOCKET };
const TIMEOUT_MS = 10_000;
const HOST = "local-tailscaled.sock";

export type TailscaleErrorCode =
  | "socket_unavailable"
  | "socket_permission"
  | "not_running"
  | "etag_conflict"
  | "provider_error";

export class TailscaleError extends Error {
  readonly code: TailscaleErrorCode;
  readonly hint?: string;
  readonly status: number;

  constructor(code: TailscaleErrorCode, message: string, opts: { hint?: string; status?: number } = {}) {
    super(message);
    this.name = "TailscaleError";
    this.code = code;
    this.hint = opts.hint;
    this.status = opts.status ?? (code === "provider_error" ? 502 : code === "etag_conflict" ? 409 : 424);
  }
}

// ---------------------------------------------------------------------------
// ServeConfig (JSON shape tailscaled returns/stores)
// ---------------------------------------------------------------------------

export interface TailscaleServeHandler {
  /** e.g. "http://127.0.0.1:3000". */
  Proxy?: string;
  Path?: string;
  Text?: string;
}

export interface TailscaleWebConfig {
  Handlers?: Record<string, TailscaleServeHandler>;
}

export interface TailscaleTcpHandler {
  HTTP?: boolean;
  HTTPS?: boolean;
  TCPForward?: string;
  TerminateTLS?: string;
}

/** `tailscaled`'s ipn.ServeConfig serialized form. Maps are keyed by "<host>:<port>". */
export interface TailscaleServeConfig {
  TCP?: Record<string, TailscaleTcpHandler>;
  Web?: Record<string, TailscaleWebConfig>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, unknown>;
}

/** One device on the tailnet, as tailscaled reports it in `/localapi/v0/status`. */
export interface TailscaleDevice {
  hostname: string | null;
  /** MagicDNS name without a trailing dot. */
  dnsName: string | null;
  /** Tailscale IPs (v4/v6). */
  addresses: string[];
  /** OS identifier ("linux", "macos", "windows", "ios", "android"…). */
  os: string | null;
  /** Currently reachable; null when tailscaled didn't say. */
  online: boolean | null;
  /** ISO timestamp tailscaled last saw the device (peers only). */
  lastSeen: string | null;
}

export interface TailscaleStatus {
  backendState: string | null;
  /** MagicDNS name without a trailing dot ("home.tail-abc.ts.net"). */
  dnsName: string | null;
  hostname: string | null;
  tailnet: string | null;
  /** MagicDNS suffix ("tail-abc.ts.net"). */
  magicDnsSuffix: string | null;
  certDomains: string[];
  /** This machine's tailnet device. */
  self: TailscaleDevice | null;
  /** Every other device on the tailnet. */
  peers: TailscaleDevice[];
}

export interface ServeEntry {
  /** "<host>:<port>" map key. */
  key: string;
  host: string;
  port: number;
  /** Handler mount point, "/" for the root. */
  path: string;
  proxy: string;
  funnel: boolean;
}

export interface SocketHttpRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface SocketHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type SocketRequestFn = (socketPath: string, req: SocketHttpRequest) => Promise<SocketHttpResponse>;

/** Default unix-socket request (like verify.ts's but with methods, a body and response headers). */
export function tailscaleSocketRequest(socketPath: string, req: SocketHttpRequest): Promise<SocketHttpResponse> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        socketPath,
        path: req.path,
        method: req.method,
        headers: { Host: HOST, ...(req.headers ?? {}) },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") headers[k] = v;
          }
          resolve({ status: res.statusCode ?? 0, headers, body });
        });
      },
    );
    r.on("timeout", () => r.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    r.on("error", reject);
    if (req.body !== undefined) r.write(req.body);
    r.end();
  });
}

export interface TailscaleClient {
  status(): Promise<TailscaleStatus>;
  /** Current serve config + its ETag (for conditional PUTs). */
  getServeConfig(): Promise<{ etag: string | null; config: TailscaleServeConfig }>;
  /** PUT the whole config; passes `If-Match` when an ETag is given. */
  putServeConfig(config: TailscaleServeConfig, opts?: { etag?: string | null }): Promise<void>;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Parse a `PeerStatus` node (Self or a Peer entry) from `/localapi/v0/status`. */
function deviceFrom(node: Record<string, unknown>): TailscaleDevice {
  const ips = Array.isArray(node.TailscaleIPs)
    ? (node.TailscaleIPs as unknown[]).filter((x): x is string => typeof x === "string" && x.length > 0)
    : [];
  return {
    hostname: str(node.HostName) ?? null,
    dnsName: str(node.DNSName)?.replace(/\.$/, "") ?? null,
    addresses: ips,
    os: str(node.OS) ?? null,
    online: typeof node.Online === "boolean" ? node.Online : null,
    lastSeen: str(node.LastSeen) ?? null,
  };
}

export function createTailscaleClient(opts: { socketPath?: string; request?: SocketRequestFn } = {}): TailscaleClient {
  const socketPath = opts.socketPath ?? TAILSCALE_SOCKET;
  const request = opts.request ?? tailscaleSocketRequest;

  async function call(req: SocketHttpRequest): Promise<SocketHttpResponse> {
    let res: SocketHttpResponse;
    try {
      res = await request(socketPath, req);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      throw new TailscaleError(
        "socket_unavailable",
        `Tailscale's local socket is not available${code ? ` (${code})` : ""}.`,
        {
          hint: "Install Tailscale on the host and mount /var/run/tailscale into the Home container (see compose.yaml).",
        },
      );
    }
    if (res.status === 403) {
      throw new TailscaleError("socket_permission", "Tailscale refused access to its local API.", {
        hint: "Run Home as root, or run `tailscale set --operator=<user>` on the host for Home's user.",
      });
    }
    if (res.status === 412) {
      throw new TailscaleError("etag_conflict", "The Tailscale serve config changed while Home was updating it.", {
        hint: "Try again — Home re-reads the current config each time.",
      });
    }
    if (res.status < 200 || res.status >= 300) {
      throw new TailscaleError("provider_error", `Tailscale's local API answered with HTTP ${res.status}.`);
    }
    return res;
  }

  return {
    async status() {
      const res = await call({ method: "GET", path: "/localapi/v0/status" });
      let s: Record<string, unknown>;
      try {
        s = JSON.parse(res.body) as Record<string, unknown>;
      } catch {
        throw new TailscaleError("provider_error", "Tailscale's local API returned an unexpected response.");
      }
      const backendState = str(s.BackendState) ?? null;
      if (backendState && backendState !== "Running") {
        throw new TailscaleError("not_running", `Tailscale is ${backendState.toLowerCase()} on this machine.`, {
          hint: backendState === "NeedsLogin" ? "Run `tailscale up` on the host and sign in." : "Start Tailscale on the host (`tailscale up`).",
        });
      }
      const self = (s.Self ?? {}) as Record<string, unknown>;
      const tailnet = (s.CurrentTailnet ?? {}) as Record<string, unknown>;
      const certDomains = Array.isArray(self.CertDomains) ? (self.CertDomains as unknown[]).filter((x): x is string => typeof x === "string") : [];
      const peers = s.Peer && typeof s.Peer === "object"
        ? Object.values(s.Peer as Record<string, unknown>)
            .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
            .map(deviceFrom)
        : [];
      peers.sort((a, b) => (a.dnsName ?? a.hostname ?? "").localeCompare(b.dnsName ?? b.hostname ?? ""));
      return {
        backendState,
        dnsName: str(self.DNSName)?.replace(/\.$/, "") ?? null,
        hostname: str(self.HostName) ?? null,
        tailnet: str(tailnet.Name) ?? str(tailnet.MagicDNSSuffix) ?? null,
        magicDnsSuffix: str(tailnet.MagicDNSSuffix) ?? null,
        certDomains,
        self: Object.keys(self).length > 0 ? deviceFrom(self) : null,
        peers,
      };
    },

    async getServeConfig() {
      const res = await call({ method: "GET", path: "/localapi/v0/serve-config" });
      let config: TailscaleServeConfig = {};
      if (res.body.trim()) {
        try {
          config = JSON.parse(res.body) as TailscaleServeConfig;
        } catch {
          throw new TailscaleError("provider_error", "Tailscale's serve config wasn't valid JSON.");
        }
      }
      return { etag: res.headers.etag ?? res.headers.ETag ?? null, config };
    },

    async putServeConfig(config, opts = {}) {
      await call({
        method: "PUT",
        path: "/localapi/v0/serve-config",
        headers: {
          "Content-Type": "application/json",
          ...(opts.etag ? { "If-Match": opts.etag } : {}),
        },
        body: JSON.stringify(config ?? {}),
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Serve entry helpers (pure)
// ---------------------------------------------------------------------------

/** Map key for a serve listener ("home.demo.ts.net:443"). */
export function serveKey(host: string, port = 443): string {
  return `${host}:${port}`;
}

export function normalizeServePath(raw: string | null | undefined): string {
  const p = (raw ?? "").trim();
  if (!p || p === "/") return "/";
  const withSlash = p.startsWith("/") ? p : `/${p}`;
  return withSlash.endsWith("/") ? withSlash.slice(0, -1) : withSlash;
}

/** Every proxy handler in the config, in a stable order (host, port, path). */
export function listServeEntries(config: TailscaleServeConfig | null | undefined): ServeEntry[] {
  const out: ServeEntry[] = [];
  for (const [key, web] of Object.entries(config?.Web ?? {})) {
    const host = key.split(":").slice(0, -1).join(":");
    const port = Number.parseInt(key.split(":").pop() ?? "", 10);
    for (const [path, handler] of Object.entries(web?.Handlers ?? {})) {
      if (!handler.Proxy) continue;
      out.push({ key, host, port, path, proxy: handler.Proxy, funnel: config?.AllowFunnel?.[key] === true });
    }
  }
  out.sort((a, b) => a.key.localeCompare(b.key) || a.path.localeCompare(b.path));
  return out;
}

/** The entry at `key` + `path`, or null. */
export function findServeEntry(config: TailscaleServeConfig | null | undefined, key: string, path: string): ServeEntry | null {
  return listServeEntries(config).find((e) => e.key === key && e.path === normalizeServePath(path)) ?? null;
}

/**
 * Set a proxy handler on `key` (HTTPS enabled on that port) and the funnel
 * flag for the whole port. Returns a NEW config object (input untouched).
 */
export function upsertServeEntry(
  config: TailscaleServeConfig | null | undefined,
  entry: { key: string; path: string; proxy: string; funnel?: boolean },
): TailscaleServeConfig {
  const next: TailscaleServeConfig = {
    ...(config ?? {}),
    TCP: { ...(config?.TCP ?? {}) },
    Web: { ...(config?.Web ?? {}) },
    AllowFunnel: { ...(config?.AllowFunnel ?? {}) },
  };
  const path = normalizeServePath(entry.path);
  const port = Number.parseInt(entry.key.split(":").pop() ?? "", 10);
  next.TCP![String(port)] = { ...(next.TCP![String(port)] ?? {}), HTTPS: true };
  const web = { ...(next.Web![entry.key] ?? {}) };
  web.Handlers = { ...(web.Handlers ?? {}), [path]: { Proxy: entry.proxy } };
  next.Web![entry.key] = web;
  if (entry.funnel === true) next.AllowFunnel![entry.key] = true;
  else if (entry.funnel === false) delete next.AllowFunnel![entry.key];
  if (next.AllowFunnel && Object.keys(next.AllowFunnel).length === 0) delete next.AllowFunnel;
  return next;
}

/**
 * Remove the handler at `key` + `path`. Cleans up the Web entry (and its
 * funnel flag) when no handlers remain. Returns the new config + whether
 * anything was removed.
 */
export function removeServeEntry(
  config: TailscaleServeConfig | null | undefined,
  target: { key: string; path: string },
): { config: TailscaleServeConfig; removed: boolean } {
  const path = normalizeServePath(target.path);
  const web = config?.Web?.[target.key];
  if (!web?.Handlers || !(path in web.Handlers)) return { config: config ?? {}, removed: false };
  const next: TailscaleServeConfig = {
    ...(config ?? {}),
    Web: { ...(config?.Web ?? {}) },
    ...(config?.AllowFunnel ? { AllowFunnel: { ...config.AllowFunnel } } : {}),
  };
  const handlers = { ...web.Handlers };
  delete handlers[path];
  if (Object.keys(handlers).length === 0) {
    delete next.Web![target.key];
    delete next.AllowFunnel?.[target.key];
    if (next.AllowFunnel && Object.keys(next.AllowFunnel).length === 0) delete next.AllowFunnel;
  } else {
    next.Web![target.key] = { ...web, Handlers: handlers };
  }
  return { config: next, removed: true };
}
