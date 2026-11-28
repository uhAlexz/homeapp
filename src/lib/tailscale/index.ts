import type { Integration } from "@/lib/db/schema";
import { isDemoMode } from "@/lib/docker";
import {
  createTailscaleClient,
  type SocketRequestFn,
  type TailscaleClient,
} from "./client";
import { getDemoTailscale } from "./demo";

export * from "./client";
export { createDemoTailscale, getDemoTailscale, resetDemoTailscaleForTests } from "./demo";

/** True when the integration talks to the local tailscaled socket (no API key stored). */
export function isSocketIntegration(integration: Pick<Integration, "kind" | "secretEnc">): boolean {
  return integration.kind === "tailscale" && !integration.secretEnc;
}

export interface TailscaleFactoryOpts {
  socketPath?: string;
  request?: SocketRequestFn;
  /** Force the in-memory demo client (tests). */
  demo?: boolean;
}

/**
 * Client for a socket-mode Tailscale integration. Returns null for API-key
 * integrations (the control-plane API cannot manage `tailscale serve`).
 */
export function tailscaleClientFor(
  integration: Integration,
  opts: TailscaleFactoryOpts = {},
): TailscaleClient | null {
  if (!isSocketIntegration(integration)) return null;
  if (opts.demo ?? isDemoMode()) return getDemoTailscale();
  return createTailscaleClient({ socketPath: opts.socketPath, request: opts.request });
}
