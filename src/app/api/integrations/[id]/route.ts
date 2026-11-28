import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { deleteIntegration, updateIntegration, updateIntegrationSchema } from "@/lib/integrations/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Body: { name?, token?, baseUrl?, recheck? }. A new token/baseUrl is verified before it is saved. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, updateIntegrationSchema);
  if ("response" in body) return body.response;
  try {
    const integration = await updateIntegration(id, body.data, { userId: auth.id });
    return NextResponse.json({ integration });
  } catch (err) {
    return handleError(err, "Could not update the integration");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    await deleteIntegration(id, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleError(err, "Could not delete the integration");
  }
}
