import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { listCloudflareTunnels } from "@/lib/cloudflare/service";

export const dynamic = "force-dynamic";

/**
 * { tunnels: CloudflareTunnelView[] } — tunnels per connected account with live
 * status/connections and the Home domains routed through each (ingress match).
 */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json(await listCloudflareTunnels(), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load Cloudflare tunnels");
  }
}
