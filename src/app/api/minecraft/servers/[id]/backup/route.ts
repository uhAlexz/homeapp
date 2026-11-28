import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { backupMinecraftServer } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Queue a world backup through the shared backups engine → { backup }. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const backup = await backupMinecraftServer(id, { userId: auth.id });
    return NextResponse.json({ backup }, { status: 202 });
  } catch (err) {
    return handleError(err, "Could not start the backup");
  }
}
