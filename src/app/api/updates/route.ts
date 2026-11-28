import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { checkAllUpdates, checkStackUpdates } from "@/lib/updates/checker";

export const dynamic = "force-dynamic";

/**
 * Registry digest checks. `?stack=<id>` checks one stack (the per-card chip);
 * bare GET checks all registered stacks. Both ride the 6h cache; `?refresh=1`
 * forces a re-check.
 */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const stackId = req.nextUrl.searchParams.get("stack");
  const force = req.nextUrl.searchParams.get("refresh") === "1";
  try {
    if (stackId) {
      const check = await checkStackUpdates(stackId, { force });
      return NextResponse.json({ check }, { headers: NO_STORE });
    }
    const checks = await checkAllUpdates({ force });
    return NextResponse.json({ checks }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not check for updates");
  }
}
