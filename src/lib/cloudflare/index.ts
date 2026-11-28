import { isDemoMode } from "@/lib/docker";
import { createCloudflareClient, type CloudflareClient } from "./client";
import { getDemoCloudflare } from "./demo";

export * from "./client";
export { createDemoCloudflare, getDemoCloudflare, resetDemoCloudflareForTests, DEMO_ACCOUNT_ID } from "./demo";

export interface CloudflareFactoryOpts {
  fetch?: typeof fetch;
  apiBase?: string;
  /** Force the in-memory demo client (tests). */
  demo?: boolean;
}

/**
 * Pick the right client for a stored integration token. `demo_…` tokens (and
 * HOME_DEMO_MODE) get the deterministic in-memory fake; anything else calls
 * the real Cloudflare v4 API.
 */
export function cloudflareClientFor(token: string, opts: CloudflareFactoryOpts = {}): CloudflareClient {
  if (opts.demo ?? (isDemoMode() || token.startsWith("demo_"))) return getDemoCloudflare();
  return createCloudflareClient(token, { fetch: opts.fetch, apiBase: opts.apiBase });
}
