import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { tailscaleModuleStatus } from "@/lib/tailscale/service";

export const dynamic = "force-dynamic";

/**
 * { integrations: TailscaleIntegrationStatus[] } — one row per Tailscale
 * integration. Socket rows carry live tailscaled status (backend state, this
 * device, peer count); API-key rows only what the last verify stored.
 */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json(await tailscaleModuleStatus(), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load Tailscale status");
  }
}
