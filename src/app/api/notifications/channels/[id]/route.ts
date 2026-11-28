import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { deleteChannel, updateChannel, updateChannelSchema } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Body: { name?, enabled?, url?, baseUrl?, topic?, token? } — kind-specific fields are enforced. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, updateChannelSchema);
  if ("response" in body) return body.response;
  try {
    const channel = await updateChannel(id, body.data, { userId: auth.id });
    return NextResponse.json({ channel });
  } catch (err) {
    return handleError(err, "Could not update the channel");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    await deleteChannel(id, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleError(err, "Could not delete the channel");
  }
}
