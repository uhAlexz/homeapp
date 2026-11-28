import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { getDb } from "@/lib/db/client";
import { getDocker } from "@/lib/docker";
import { detectMinecraftCandidates } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

/**
 * { candidates: MinecraftCandidate[] } — Docker workloads that look like
 * Minecraft servers and aren't owned by a stack yet. Docker problems report
 * an empty list rather than failing the module page.
 */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    const candidates = await detectMinecraftCandidates(getDocker(), { db: getDb() });
    return NextResponse.json({ candidates }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not scan Docker for Minecraft servers");
  }
}
