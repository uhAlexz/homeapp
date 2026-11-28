import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { scanInputSchema, scanSource } from "@/lib/importers/service";

export const dynamic = "force-dynamic";

/** POST { source, baseUrl?, apiToken?, dataPath? } → ImportPlan { source, apps, warnings }. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, scanInputSchema);
  if ("response" in body) return body.response;
  try {
    const plan = await scanSource(body.data, { userId: auth.id });
    return NextResponse.json(plan);
  } catch (err) {
    return handleError(err, "Could not scan the source");
  }
}
