import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { listScheduleRuns } from "@/lib/schedules/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { runs: ScheduleRunView[] } newest first. ?limit=1..100 (default 20). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const raw = Number(req.nextUrl.searchParams.get("limit") ?? "");
  const limit = Number.isFinite(raw) && raw > 0 ? raw : undefined;
  try {
    return NextResponse.json({ runs: await listScheduleRuns(id, { limit }) }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the run history");
  }
}
