import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { installModSchema, installServerMod, searchServerMods } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * `?q=<query>&offset=<n>` → Modrinth search scoped to this server's kind
 * (mods for Fabric/Forge, plugins for Paper/Purpur), loader and game version.
 * `{ hits, total, offset, limit, kind }`. Vanilla and Bedrock 400.
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const q = req.nextUrl.searchParams.get("q") ?? "";
  const offset = Number(req.nextUrl.searchParams.get("offset") ?? 0) || 0;
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? 20) || 20;
  try {
    const result = await searchServerMods(id, q, { offset: Math.max(0, offset), limit });
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not search Modrinth");
  }
}

/** Body: { projectId, versionId? } → install a compatible file into mods/ or plugins/. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, installModSchema);
  if ("response" in body) return body.response;
  try {
    const result = await installServerMod(
      id,
      body.data.projectId,
      { ...(body.data.versionId ? { versionId: body.data.versionId } : {}) },
      { userId: auth.id },
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleError(err, "Could not install the mod");
  }
}
