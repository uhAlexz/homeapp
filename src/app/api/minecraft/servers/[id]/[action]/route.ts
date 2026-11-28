import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, handleError, isAuthError } from "@/lib/api/http";
import { MINECRAFT_ACTIONS, runMinecraftAction, type MinecraftAction } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string; action: string }>;
}

/** POST /api/minecraft/servers/<id>/<start|stop|restart> → { deployment }. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id, action } = await ctx.params;
  if (!(MINECRAFT_ACTIONS as readonly string[]).includes(action)) {
    return errorJson(404, "Unknown server action.", { code: "not_found" });
  }
  try {
    const deployment = await runMinecraftAction(id, action as MinecraftAction, { userId: auth.id });
    return NextResponse.json({ deployment }, { status: 202 });
  } catch (err) {
    return handleError(err, "Could not run the server action");
  }
}
