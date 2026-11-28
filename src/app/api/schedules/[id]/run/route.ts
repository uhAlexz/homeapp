import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { runScheduleNow } from "@/lib/schedules/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Run now via the scheduler's dispatch (same as a timed run; next_run_at unchanged).
 * 202 { run: ScheduleRunView, schedule: ScheduleView } — `run.status` may still be
 * "running"; poll GET /api/schedules/:id/runs. 409 { code: "schedule_running" } when one is in flight.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const result = await runScheduleNow(id, { userId: auth.id });
    return NextResponse.json(result, { status: 202 });
  } catch (err) {
    return handleError(err, "Could not run the schedule");
  }
}
