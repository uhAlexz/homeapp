import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { restoreBackup, restoreBackupSchema } from "@/lib/backups/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Body { mode: "replace"|"merge", confirm: true }. 202 { restore } — the
 * restore runs async; poll the backup view's `restore` field for the result.
 * 409 deployment_running while a deployment is in flight for the stack,
 * 400 when confirm isn't true or the backup isn't finished.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, restoreBackupSchema);
  if ("response" in body) return body.response;
  try {
    const restore = await restoreBackup(id, body.data, { userId: auth.id });
    return NextResponse.json({ restore }, { status: 202, headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not start the restore");
  }
}
