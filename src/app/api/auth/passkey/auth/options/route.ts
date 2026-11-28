import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { handleError } from "@/lib/api/http";
import { assertSameOrigin } from "@/lib/auth/guards";
import { generateAuthOpts, WEBAUTHN_COOKIE, webauthnCookieOptions } from "@/lib/auth/webauthn";

export const dynamic = "force-dynamic";

const bodySchema = z
  .object({ username: z.string().trim().min(1).max(64).optional() })
  .optional();

/**
 * Public: start a passkey sign-in. Optional `username` scopes the ceremony to
 * that account's credentials; without it the browser offers discoverable ones.
 */
export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  let raw: unknown = {};
  try {
    const text = await req.text();
    if (text) raw = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    const { options, challengeCookie } = await generateAuthOpts(parsed.data?.username, req);
    const res = NextResponse.json({ options });
    res.cookies.set(WEBAUTHN_COOKIE, challengeCookie, webauthnCookieOptions(req));
    return res;
  } catch (err) {
    return handleError(err, "Couldn't start passkey sign-in");
  }
}
