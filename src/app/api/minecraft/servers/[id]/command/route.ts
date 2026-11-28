import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { minecraftCommandSchema, sendMinecraftCommand } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Body: { command } → { output }. Runs `rcon-cli <command>` in the server container. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, minecraftCommandSchema);
  if ("response" in body) return body.response;
  try {
    const output = await sendMinecraftCommand(id, body.data.command, { userId: auth.id });
    return NextResponse.json({ output });
  } catch (err) {
    return handleError(err, "Could not send the command");
  }
}
