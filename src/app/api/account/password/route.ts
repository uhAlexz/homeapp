import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import {
  isAuthError,
  requireApiUser,
  assertSameOrigin,
} from "@/lib/auth/guards";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { deleteAllUserSessions, SESSION_COOKIE } from "@/lib/auth/session";
import { writeAudit } from "@/lib/db/audit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password"),
  newPassword: z.string().min(10, "Password must be at least 10 characters"),
});

/** Which form field a 400 belongs to, so the client can mark it invalid. */
type PasswordField = "current" | "next" | "confirm";

const FIELD_FOR_PATH: Record<string, PasswordField> = {
  currentPassword: "current",
  newPassword: "next",
};

export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = FIELD_FOR_PATH[String(issue?.path[0] ?? "")];
    return NextResponse.json(
      { error: issue?.message ?? "Invalid request", ...(field ? { field } : {}) },
      { status: 400 },
    );
  }

  const db = getDb();
  const rows = await db.select().from(users).where(eq(users.id, auth.id)).limit(1);
  const user = rows[0];
  if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
    return NextResponse.json(
      { error: "Current password is incorrect", field: "current" satisfies PasswordField },
      { status: 400 },
    );
  }

  await db
    .update(users)
    .set({ passwordHash: hashPassword(parsed.data.newPassword) })
    .where(eq(users.id, user.id));

  // Invalidate every session, including this one — the client re-logs in.
  await deleteAllUserSessions(user.id, db);
  await writeAudit({ userId: user.id, action: "account.password_changed" });

  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}
