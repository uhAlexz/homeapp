import { NextResponse, type NextRequest } from "next/server";
import { isAuthError, requireApiUser } from "@/lib/auth/guards";
import { planDebloat } from "@/lib/debloat/plan";
import { getDocker } from "@/lib/docker";
import { dockerErrorResponse } from "../errors";

export const dynamic = "force-dynamic";

/** Dry run: returns the DebloatPlan JSON. Nothing is deleted. */
export async function GET(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  const docker = getDocker();
  try {
    return NextResponse.json(planDebloat(await docker.diskUsage()), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return dockerErrorResponse(docker, err);
  }
}
