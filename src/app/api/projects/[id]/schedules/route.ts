import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { createSchedule, createScheduleSchema, listProjectSchedules } from "@/lib/schedules/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { schedules: ScheduleView[] } (src/lib/schedules/types.ts), newest first. Project by id or slug. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json({ schedules: await listProjectSchedules(id) }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load schedules");
  }
}

/**
 * Body { name, kind: "restart"|"redeploy"|"pull", stackId: string|null (null = all stacks), cron, timezone: string|null, enabled }.
 * 201 { schedule }. Invalid cron → 400 { code: "invalid_cron", field: "cron", hint }.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, createScheduleSchema);
  if ("response" in body) return body.response;
  try {
    const schedule = await createSchedule(id, body.data, { userId: auth.id });
    return NextResponse.json({ schedule }, { status: 201 });
  } catch (err) {
    return handleError(err, "Could not create the schedule");
  }
}
