import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { loadProjectStorage } from "@/lib/storage/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * ProjectStorage (src/lib/storage/types.ts):
 * { stacks: [{ stackId, name, composeProject, containers: [{ id, name, service, state, mounts: [{ type, name, source, destination, mode }], error? }] }],
 *   volumes: [{ name, driver, mountpoint, size (-1 unknown), createdAt, stackId, containers, refCount, sharedOutside, unused }],
 *   totals: { volumes, bytes, unknownSizes, bindMounts, tmpfsMounts }, sizesAvailable, docker: { reachable, message? } }
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  await ensureDemoSeed();
  try {
    return NextResponse.json(await loadProjectStorage(id), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the project's storage");
  }
}
