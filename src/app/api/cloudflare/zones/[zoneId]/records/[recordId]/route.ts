import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { deleteZoneRecord } from "@/lib/cloudflare/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ zoneId: string; recordId: string }>;
}

/**
 * { ok: true }. Records carrying the "Managed by Home" comment are refused
 * (400 managed_record) — deleting them would break a domain.
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { zoneId, recordId } = await ctx.params;
  const integrationId = req.nextUrl.searchParams.get("integration") ?? undefined;
  try {
    await deleteZoneRecord(zoneId, recordId, integrationId, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleError(err, "Could not delete the DNS record");
  }
}
