import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db/client";
import { users, type User } from "@/lib/db/schema";
import { SESSION_COOKIE, getSessionUser } from "./session";

async function userCount(): Promise<number> {
  const rows = await getDb().select({ id: users.id }).from(users);
  return rows.length;
}

/** Guard for server components and layouts. Redirects when unauthenticated. */
export async function requireUser(): Promise<User> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  const user = await getSessionUser(token);
  if (user) return user;
  const count = await userCount();
  redirect(count === 0 ? "/onboarding" : "/login");
}

/** Guard for route handlers. Returns 401 JSON when unauthenticated. */
export async function requireApiUser(req: NextRequest): Promise<User | NextResponse> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const user = await getSessionUser(token);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return user;
}

export function isAuthError(value: User | NextResponse): value is NextResponse {
  return value instanceof NextResponse;
}

/** CSRF guard for mutating API routes: Origin host must match request host. */
export function assertSameOrigin(req: NextRequest): NextResponse | null {
  const origin = req.headers.get("origin");
  if (!origin) return null; // non-browser clients send no Origin
  try {
    const originHost = new URL(origin).host;
    const host =
      req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
    if (!host || originHost !== host) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  } catch {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return null;
}

export function isSecureRequest(req: Request): boolean {
  if (process.env.HOME_SECURE_COOKIES === "true") return true;
  const proto = req.headers.get("x-forwarded-proto");
  if (proto === "https") return true;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function sessionCookieOptions(req: Request) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: isSecureRequest(req),
    maxAge: 30 * 24 * 60 * 60,
  };
}

export { SESSION_COOKIE };
