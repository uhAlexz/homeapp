import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { unreadCount } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

/** { count: number } — the badge behind the topbar bell (polled). */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json({ count: await unreadCount() }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not count notifications");
  }
}
