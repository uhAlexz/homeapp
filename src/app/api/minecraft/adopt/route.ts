import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { adoptMinecraftServer, adoptMinecraftServerSchema } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

/**
 * Body: { key, name? } — key is a workload identity from GET
 * /api/minecraft/candidates (compose project, swarm service or container
 * name). Creates a `local` stack under the Minecraft project bound to the
 * existing containers — nothing is redeployed.
 */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, adoptMinecraftServerSchema);
  if ("response" in body) return body.response;
  try {
    const result = await adoptMinecraftServer(body.data, { userId: auth.id });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleError(err, "Could not adopt the server");
  }
}
