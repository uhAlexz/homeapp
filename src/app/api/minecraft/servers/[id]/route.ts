import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import {
  deleteMinecraftServer,
  getMinecraftServer,
  updateMinecraftServer,
  updateMinecraftServerSchema,
} from "@/lib/minecraft/service";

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

/**
 * Body: { name?, jvmOpts?, aikarFlags?, command?, apply? } — rename and/or
 * update startup settings. Compose edits land in the server's compose file;
 * apply: true enqueues an up deployment so they take effect.
 */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, updateMinecraftServerSchema);
  if ("response" in body) return body.response;
  try {
    const { server, deployment } = await updateMinecraftServer(id, body.data, { userId: auth.id });
    return NextResponse.json({ server, deployment });
  } catch (err) {
    return handleError(err, "Could not update the server");
  }
}

/**
 * Remove the server (its stack + managed files). Options via JSON body or
 * query: { down?: boolean, removeVolumes?: boolean } (?down=1&removeVolumes=1).
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const q = req.nextUrl.searchParams;
  const flag = (v: string | null) => v === "1" || v === "true";
  let opts = { down: flag(q.get("down")), removeVolumes: flag(q.get("removeVolumes")) };
  const text = await req.text().catch(() => "");
  if (text.trim()) {
    try {
      const parsed = JSON.parse(text) as { down?: boolean; removeVolumes?: boolean };
      opts = { down: opts.down || parsed.down === true, removeVolumes: opts.removeVolumes || parsed.removeVolumes === true };
    } catch {
      /* malformed body — query flags still apply */
    }
  }
  try {
    const result = await deleteMinecraftServer(id, opts, { userId: auth.id });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleError(err, "Could not delete the server");
  }
}
