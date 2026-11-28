import type {
  TailscaleClient,
  TailscaleServeConfig,
  TailscaleStatus,
} from "./client";

/**
 * Deterministic in-memory tailscaled for demo mode and tests:
 * home.demo.ts.net, one serve-config map with a monotonically increasing ETag.
 */

export interface DemoTailscaleClient extends TailscaleClient {
  /** Live config object (mutated by putServeConfig). */
  state: { config: TailscaleServeConfig; etagSeq: number };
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
        certDomains: [dnsName],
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
