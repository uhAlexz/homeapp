import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { assertSameOrigin, sessionCookieOptions, SESSION_COOKIE } from "@/lib/auth/guards";
import { verifyPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import {
  checkLoginRateLimit,
  clearLoginAttempts,
  recordLoginAttempt,
  sweepLoginRateLimits,
} from "@/lib/auth/rate-limit";
import { writeAudit } from "@/lib/db/audit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "local";
}

export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const { username, password } = parsed.data;

  sweepLoginRateLimits();
  const ip = clientIp(req);
  const limit = checkLoginRateLimit(ip, username);
  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterSec / 60));
    return NextResponse.json(
      {
        error: `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
        // Mirrors the Retry-After header for clients that only read the body.
        retryAfter: limit.retryAfterSec,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.username, username.toLowerCase()))
    .limit(1);
  const user = rows[0];

  const ok = user ? verifyPassword(password, user.passwordHash) : false;
  if (!user || !ok) {
    recordLoginAttempt(ip, username);
    await writeAudit({ action: "auth.login_failed", target: username });
    return NextResponse.json(
      { error: "Incorrect username or password" },
      { status: 401 },
    );
  }

  clearLoginAttempts(ip, username);
  const token = await createSession(user.id, db);
  await writeAudit({ userId: user.id, action: "auth.login", target: user.username });

  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(req));
  return res;
}
