import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { tailscaleServeEntries } from "@/lib/tailscale/service";

export const dynamic = "force-dynamic";

/**
 * { integrations: TailscaleIntegrationServe[], domains: TailscaleDomainRef[] } —
 * the live `tailscale serve` config per socket integration, correlated with
 * Home's tailscale domains (live = a serve entry backs hostname + path).
 */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json(await tailscaleServeEntries(), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load Tailscale serve entries");
  }
}
