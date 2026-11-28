import { NextResponse, type NextRequest } from "next/server";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import { handleError, parseBody } from "@/lib/api/http";
import { assertSameOrigin, sessionCookieOptions, SESSION_COOKIE } from "@/lib/auth/guards";
import {
  checkLoginRateLimit,
  clearLoginAttempts,
  recordLoginAttempt,
  sweepLoginRateLimits,
} from "@/lib/auth/rate-limit";
import { createSession } from "@/lib/auth/session";
import { verifyAuth, WEBAUTHN_COOKIE } from "@/lib/auth/webauthn";
import { writeAudit } from "@/lib/db/audit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  response: z.record(z.string(), z.unknown()),
});

/** Fallback message — the service layer already sends the same generic text. */
const PASSKEY_FALLBACK = "That passkey didn't work — try again or use your password.";

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "local";
}

function clearChallenge(res: NextResponse): NextResponse {
  res.cookies.set(WEBAUTHN_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}

/**
 * Public: finish a passkey sign-in. On success issues the exact same session
 * cookie as POST /api/auth/login (createSession + sessionCookieOptions).
 */
export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const body = await parseBody(req, bodySchema);
  if ("response" in body) return body.response;

  // Passkey attempts share the login rate limiter under a pseudo-username.
  sweepLoginRateLimits();
  const ip = clientIp(req);
  const limit = checkLoginRateLimit(ip, "passkey");
  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterSec / 60));
    return NextResponse.json(
      {
        error: `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
        retryAfter: limit.retryAfterSec,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  try {
    const { user } = await verifyAuth(
      { response: body.data.response as unknown as AuthenticationResponseJSON },
      req.cookies.get(WEBAUTHN_COOKIE)?.value,
      req,
    );

    clearLoginAttempts(ip, "passkey");
    const token = await createSession(user.id);
    await writeAudit({
      userId: user.id,
      action: "auth.login",
      target: user.username,
      details: { method: "passkey" },
    });

    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(req));
    res.cookies.set(WEBAUTHN_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
    return res;
  } catch (err) {
    recordLoginAttempt(ip, "passkey");
    await writeAudit({ action: "auth.login_failed", details: { method: "passkey" } });
    return clearChallenge(handleError(err, PASSKEY_FALLBACK));
  }
}
