import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { listServerModVersions } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** `?project=<id>` → { versions } — compatible Modrinth versions for the picker, newest first. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const projectId = req.nextUrl.searchParams.get("project")?.trim();
  if (!projectId) {
    return errorJson(400, "Provide a project id.", { code: "invalid_request", field: "project" });
  }
  try {
    return NextResponse.json(await listServerModVersions(id, projectId), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load versions");
  }
}
