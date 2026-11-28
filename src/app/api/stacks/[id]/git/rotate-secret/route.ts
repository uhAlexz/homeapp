import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { rotateWebhookSecret } from "@/lib/git/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** POST: rotate the webhook secret. The provider hook must be updated to match. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const git = await rotateWebhookSecret(id, { userId: auth.id });
    return NextResponse.json({ git });
  } catch (err) {
    return handleError(err, "Could not rotate the webhook secret");
  }
}
