import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { detectInputSchema, detectSource } from "@/lib/importers/service";

export const dynamic = "force-dynamic";

/** POST { source, baseUrl?, apiToken?, dataPath? } → { detected, error?, hint? }. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, detectInputSchema);
  if ("response" in body) return body.response;
  try {
    const out = await detectSource(body.data, { userId: auth.id });
    return NextResponse.json(out);
  } catch (err) {
    return handleError(err, "Could not check the source");
  }
}
