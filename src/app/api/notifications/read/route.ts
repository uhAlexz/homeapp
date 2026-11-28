import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { markRead, markReadSchema } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

/** Body: { ids: string[] } or { all: true }. Returns { ok: true, count }. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, markReadSchema);
  if ("response" in body) return body.response;
  try {
    const count = await markRead(body.data);
    return NextResponse.json({ ok: true, count });
  } catch (err) {
    return handleError(err, "Could not mark notifications read");
  }
}
