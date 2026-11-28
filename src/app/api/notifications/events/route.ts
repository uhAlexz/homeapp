import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { listEvents } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

/** { events: NotificationEventView[] } — ?limit=<n> (≤100), ?before=<ISO cursor>. */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? "20");
  const before = req.nextUrl.searchParams.get("before");
  try {
    return NextResponse.json(
      { events: await listEvents({ limit: Number.isFinite(limit) ? limit : 20, before: before ?? undefined }) },
      { headers: NO_STORE },
    );
  } catch (err) {
    return handleError(err, "Could not load notifications");
  }
}
