import type {
  TailscaleClient,
  TailscaleDevice,
  TailscaleServeConfig,
  TailscaleStatus,
} from "./client";

/**
 * Deterministic in-memory tailscaled for demo mode and tests:
 * home.demo.ts.net, a few fixture peers and one serve-config map with a
 * monotonically increasing ETag.
 */

export interface DemoTailscaleClient extends TailscaleClient {
  /** Live config object (mutated by putServeConfig). */
  state: { config: TailscaleServeConfig; etagSeq: number };
}

/** Fixture peers so the module page isn't empty in demo (verify reports `devices: 4`). */
function demoPeers(tailnet: string): TailscaleDevice[] {
  return [
    {
      hostname: "laptop",
      dnsName: `laptop.${tailnet}`,
      addresses: ["100.100.100.2"],
      os: "linux",
      online: true,
      lastSeen: null,
    },
    {
      hostname: "phone",
      dnsName: `phone.${tailnet}`,
      addresses: ["100.100.100.3"],
      os: "android",
      online: false,
      lastSeen: new Date(Date.now() - 36 * 3_600_000).toISOString(),
    },
    {
      hostname: "workstation",
      dnsName: `workstation.${tailnet}`,
      addresses: ["100.100.100.4", "fd7a:115c:a1e0::4"],
      os: "windows",
      online: true,
      lastSeen: null,
    },
  ];
}

export function createDemoTailscale(opts: { dnsName?: string; tailnet?: string; hostname?: string } = {}): DemoTailscaleClient {
  const dnsName = opts.dnsName ?? "home.demo.ts.net";
  const tailnet = opts.tailnet ?? "demo.ts.net";
  const hostname = opts.hostname ?? "home";
  const state = { config: {} as TailscaleServeConfig, etagSeq: 0 };

  return {
    state,
    async status(): Promise<TailscaleStatus> {
      return {
        backendState: "Running",
        dnsName,
        hostname,
        tailnet,
        magicDnsSuffix: tailnet,
        certDomains: [dnsName],
        self: {
          hostname,
          dnsName,
          addresses: ["100.100.100.1", "fd7a:115c:a1e0::1"],
          os: "linux",
          online: true,
          lastSeen: null,
        },
        peers: demoPeers(tailnet),
      };
    },
    async getServeConfig() {
      return { etag: `W/"demo-${state.etagSeq}"`, config: JSON.parse(JSON.stringify(state.config)) as TailscaleServeConfig };
    },
    async putServeConfig(config) {
      state.config = JSON.parse(JSON.stringify(config ?? {})) as TailscaleServeConfig;
      state.etagSeq++;
    },
  };
}

const g = globalThis as unknown as { __homeDemoTailscale?: DemoTailscaleClient };

/** Process-wide demo client so serve entries persist across API calls. */
export function getDemoTailscale(): DemoTailscaleClient {
  g.__homeDemoTailscale ??= createDemoTailscale();
  return g.__homeDemoTailscale;
}

/** Test hook. */
export function resetDemoTailscaleForTests(): void {
  g.__homeDemoTailscale = undefined;
}
