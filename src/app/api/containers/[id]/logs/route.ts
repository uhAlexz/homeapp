import { NextResponse, type NextRequest } from "next/server";
import { isAuthError, requireApiUser } from "@/lib/auth/guards";
import { getDocker } from "@/lib/docker";
import { containerLogs, ServiceError } from "@/lib/projects/service";
import { dockerErrorResponse } from "@/app/api/debloat/errors";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;

  const tailParam = Number(req.nextUrl.searchParams.get("tail"));
  const tail = Number.isFinite(tailParam) && tailParam > 0 ? tailParam : undefined;

  try {
    const { lines } = await containerLogs(decodeURIComponent(id), tail, getDocker());
    return NextResponse.json({ lines }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return dockerErrorResponse(getDocker(), err);
  }
}
