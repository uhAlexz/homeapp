import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, SESSION_COOKIE } from "@/lib/auth/guards";
import { deleteSession } from "@/lib/auth/session";
import { writeAudit } from "@/lib/db/audit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    await deleteSession(token);
    await writeAudit({ action: "auth.logout" });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}
