import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { getStackCompose, putComposeSchema, updateStackCompose } from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { content, path, validation: { ok, error?, services?, volumes? } } */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json(await getStackCompose(id), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not read the compose file");
  }
}

/** Body { content }. Invalid files → 400 { error, code: "invalid_compose", hint, field: "compose" }. Does not redeploy. */
export async function PUT(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, putComposeSchema);
  if ("response" in body) return body.response;
  try {
    return NextResponse.json(await updateStackCompose(id, body.data.content, { userId: auth.id }));
  } catch (err) {
    return handleError(err, "Could not save the compose file");
  }
}
