import { NextResponse, type NextRequest } from "next/server";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { verifyRegistration, WEBAUTHN_COOKIE } from "@/lib/auth/webauthn";
import { writeAudit } from "@/lib/db/audit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  response: z.record(z.string(), z.unknown()),
  name: z.string().trim().min(1).max(60).optional(),
});

function clearChallenge(res: NextResponse): NextResponse {
  res.cookies.set(WEBAUTHN_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}

/** Finish a registration: verifies the attestation and stores the credential. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, bodySchema);
  if ("response" in body) return body.response;
  try {
    const passkey = await verifyRegistration(
      auth,
      {
        response: body.data.response as unknown as RegistrationResponseJSON,
        name: body.data.name,
      },
      req.cookies.get(WEBAUTHN_COOKIE)?.value,
      req,
    );
    await writeAudit({ userId: auth.id, action: "auth.passkey_added", target: passkey.name });
    const res = NextResponse.json({
      ok: true,
      passkey: {
        id: passkey.id,
        name: passkey.name,
        createdAt: passkey.createdAt.toISOString(),
        lastUsedAt: null,
      },
    });
    res.cookies.set(WEBAUTHN_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
    return res;
  } catch (err) {
    return clearChallenge(handleError(err, "Couldn't add that passkey"));
  }
}

