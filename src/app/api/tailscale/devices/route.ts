import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { tailscaleDevices } from "@/lib/tailscale/service";

export const dynamic = "force-dynamic";

/**
 * { integrations: TailscaleIntegrationDevices[] } — self + peers per socket
 * integration. API-key rows are "unsupported" (the client surface is
 * LocalAPI-only); a failing socket is "unavailable" with error + hint.
 */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json(await tailscaleDevices(), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load Tailscale devices");
  }
}
