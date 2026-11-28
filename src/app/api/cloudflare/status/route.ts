import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { cloudflareStatus } from "@/lib/cloudflare/service";

export const dynamic = "force-dynamic";

/** { integrations: CloudflareIntegrationView[] } — live state per saved Cloudflare account. */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json(await cloudflareStatus(), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the Cloudflare connection state");
  }
}
