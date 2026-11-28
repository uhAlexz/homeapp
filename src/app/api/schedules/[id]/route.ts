import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import {
  deleteSchedule,
  getScheduleOr404,
  toScheduleView,
  updateSchedule,
  updateScheduleSchema,
} from "@/lib/schedules/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { schedule: ScheduleView } (stackName is null here; the project list includes it). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json({ schedule: toScheduleView(await getScheduleOr404(id), null) }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the schedule");
  }
}

/** Body: any subset of { name, kind, stackId, cron, timezone, enabled }. next_run_at is recomputed. { schedule }. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, updateScheduleSchema);
  if ("response" in body) return body.response;
  try {
    return NextResponse.json({ schedule: await updateSchedule(id, body.data, { userId: auth.id }) });
  } catch (err) {
    return handleError(err, "Could not update the schedule");
  }
}

/** { ok: true }. Run history is deleted with it. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    await deleteSchedule(id, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleError(err, "Could not delete the schedule");
  }
}
