import { NextResponse, type NextRequest } from "next/server";
import { guard, isAuthError } from "@/lib/api/http";
import { getDocker } from "@/lib/docker";
import { liveStats } from "@/lib/projects/service";
import { dockerErrorResponse } from "@/app/api/debloat/errors";

export const dynamic = "force-dynamic";

/** Lightweight per-container stats snapshot for fast UI polls. */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const client = getDocker();
  try {
    return NextResponse.json(await liveStats(client));
  } catch (err) {
    return dockerErrorResponse(client, err);
  }
}
