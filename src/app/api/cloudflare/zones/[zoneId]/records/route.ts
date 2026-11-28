import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { createRecordSchema, createZoneRecord, listZoneRecords } from "@/lib/cloudflare/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ zoneId: string }>;
}

/** The owning integration: `?integration=<id>` — optional when only one account can see the zone. */
function requestedIntegration(req: NextRequest): string | undefined {
  return req.nextUrl.searchParams.get("integration") ?? undefined;
}

/** { records: CloudflareRecordView[] } — DNS records in the zone (first 50). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { zoneId } = await ctx.params;
  try {
    return NextResponse.json(await listZoneRecords(zoneId, requestedIntegration(req)), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the DNS records");
  }
}

/**
 * Create or update a record. Body: { type, name, content, ttl?, proxied?, integrationId? }.
 * A record of the same type+name is updated (created: false), else created (created: true).
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { zoneId } = await ctx.params;
  const body = await parseBody(req, createRecordSchema);
  if ("response" in body) return body.response;
  try {
    const result = await createZoneRecord(
      zoneId,
      { ...body.data, integrationId: body.data.integrationId ?? requestedIntegration(req) },
      { userId: auth.id },
    );
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (err) {
    return handleError(err, "Could not save the DNS record");
  }
}
