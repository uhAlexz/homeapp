import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { putEnvSchema } from "@/lib/projects/service";
import { getStackEnv, putStackEnv } from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { vars: { key, value }[], path } — the .env next to the stack's compose file. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json(await getStackEnv(id), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not read the environment file");
  }
}

/** Body { vars: { key, value }[] }; comments in the file are preserved. */
export async function PUT(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, putEnvSchema);
  if ("response" in body) return body.response;
  try {
    return NextResponse.json(await putStackEnv(id, body.data.vars, { userId: auth.id }));
  } catch (err) {
    return handleError(err, "Could not save the environment file");
  }
}
