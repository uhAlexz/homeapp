import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { listMinecraftPlayers } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { players: Player[] } — the online players (rcon `list` on Java; empty for Bedrock/stopped). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const players = await listMinecraftPlayers(id);
    return NextResponse.json({ players }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the players");
  }
}
