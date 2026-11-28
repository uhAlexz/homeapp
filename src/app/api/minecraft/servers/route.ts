import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import {
  createMinecraftServer,
  createMinecraftServerSchema,
  listMinecraftServers,
} from "@/lib/minecraft/service";
import type { CreateServerInput } from "@/lib/adapters/minecraft";

export const dynamic = "force-dynamic";

/** { servers: MinecraftServer[] } — every stack of the auto-created "Minecraft" project. */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    const servers = await listMinecraftServers();
    return NextResponse.json({ servers }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the Minecraft servers");
  }
}

/**
 * Body: { name, edition, type?, version?, port?, memoryMb?, maxPlayers?, eula: true }.
 * Creates the inline stack inside the "Minecraft" project and deploys it.
 */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, createMinecraftServerSchema);
  if ("response" in body) return body.response;
  try {
    const result = await createMinecraftServer(body.data as CreateServerInput, { userId: auth.id });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleError(err, "Could not create the Minecraft server");
  }
}
