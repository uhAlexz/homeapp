import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { getMinecraftServer } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { server: MinecraftServer } */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const server = await getMinecraftServer(id);
    return NextResponse.json({ server }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the Minecraft server");
  }
}
