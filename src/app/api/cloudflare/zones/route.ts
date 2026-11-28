import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { listCloudflareZones } from "@/lib/cloudflare/service";

export const dynamic = "force-dynamic";

/** { zones: CloudflareZoneView[] } — every zone the connected accounts can see. */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json(await listCloudflareZones(), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load Cloudflare zones");
  }
}
