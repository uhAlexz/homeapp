import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { applyInputSchema, applyImport } from "@/lib/importers/service";

export const dynamic = "force-dynamic";

/** POST { source, …credentials, selectedIds[], dryRun? } → ImportResult { created, skipped }. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, applyInputSchema);
  if ("response" in body) return body.response;
  try {
    const result = await applyImport(body.data, { userId: auth.id });
    return NextResponse.json(result);
  } catch (err) {
    return handleError(err, "Import failed");
  }
}
