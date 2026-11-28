import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { deleteBackup, getBackupView } from "@/lib/backups/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { backup: BackupView } (src/lib/backups/types.ts). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json({ backup: await getBackupView(id) }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the backup");
  }
}

/**
 * Deletes the row and the archive + manifest on disk. { ok: true }.
 * 409 backup_busy while the backup (or a restore of it) is in flight.
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    await deleteBackup(id, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleError(err, "Could not delete the backup");
  }
}
