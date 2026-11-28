import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { createIntegration, createIntegrationSchema, listIntegrations } from "@/lib/integrations/service";

export const dynamic = "force-dynamic";

/** { integrations: IntegrationView[] } — tokens are never returned, only `hint` ("…abcd"). */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json({ integrations: await listIntegrations() }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load integrations");
  }
}

/**
 * Verify and save. Body: { kind, token?, baseUrl?, mode?: "socket"|"apikey", name? }.
 * Verification failures return 400/401/403/424/502/504 with { error, code, hint, field }.
 */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, createIntegrationSchema);
  if ("response" in body) return body.response;
  try {
    const integration = await createIntegration(body.data, { userId: auth.id });
    return NextResponse.json({ integration }, { status: 201 });
  } catch (err) {
    return handleError(err, "Could not save the integration");
  }
}
