import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { getGitSettings, updateGitSettings, updateGitSettingsSchema } from "@/lib/git/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Git settings view for the stack's Source card (never includes the secret). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json({ git: await getGitSettings(id) }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the git settings");
  }
}

/** PATCH: branch / composeFile / autoDeploy / pollIntervalMin. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, updateGitSettingsSchema);
  if ("response" in body) return body.response;
  try {
    const git = await updateGitSettings(id, body.data, { userId: auth.id });
    return NextResponse.json({ git });
  } catch (err) {
    return handleError(err, "Could not update the git settings");
  }
}
