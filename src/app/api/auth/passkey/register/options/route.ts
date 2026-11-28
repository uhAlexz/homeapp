import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { generateRegistrationOpts, WEBAUTHN_COOKIE, webauthnCookieOptions } from "@/lib/auth/webauthn";

export const dynamic = "force-dynamic";

/** Start a passkey registration: creation options + a signed challenge cookie. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  try {
    const { options, challengeCookie } = await generateRegistrationOpts(auth, req);
    const res = NextResponse.json({ options });
    res.cookies.set(WEBAUTHN_COOKIE, challengeCookie, webauthnCookieOptions(req));
    return res;
  } catch (err) {
    return handleError(err, "Couldn't start passkey setup");
  }
}
