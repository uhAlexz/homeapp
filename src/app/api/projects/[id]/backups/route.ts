import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { createBackup, createBackupSchema, listProjectBackups } from "@/lib/backups/service";
import { ensureDemoSeed } from "@/lib/demo/seed";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * { backups: BackupView[], summary, storage } (src/lib/backups/types.ts),
 * newest first. Project by id or slug. Rows still queued/running carry live
 * `progress` — poll while any are in flight.
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  await ensureDemoSeed();
  try {
    return NextResponse.json(await listProjectBackups(id), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load backups");
  }
}

/**
 * Body { stackId, volumes: "all"|string[], includeFiles, stopContainers }.
 * 202 { backup } — the backup is queued and runs async; poll the list for
 * status/progress. Unknown volume names → 400 { code: "unknown_volume" }.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  await ensureDemoSeed();
  const body = await parseBody(req, createBackupSchema);
  if ("response" in body) return body.response;
  try {
    const backup = await createBackup(id, body.data, { userId: auth.id });
    return NextResponse.json({ backup }, { status: 202, headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not start the backup");
  }
}
