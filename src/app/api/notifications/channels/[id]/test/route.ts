import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { sendChannelTest } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Send a test notification through the channel. Delivery failures return 502. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const channel = await sendChannelTest(id);
    return NextResponse.json({ channel });
  } catch (err) {
    return handleError(err, "Could not send the test notification");
  }
}
