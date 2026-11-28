import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { readDeploymentLog } from "@/lib/deploy/engine";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Incremental tail: GET ?offset=<bytes> → { lines: { ts, stream, text }[], nextOffset, done }.
 * Poll with the returned nextOffset until done is true.
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const offset = Number.parseInt(req.nextUrl.searchParams.get("offset") ?? "0", 10);
  try {
    const chunk = await readDeploymentLog(id, { offset: Number.isFinite(offset) ? offset : 0 });
    return NextResponse.json(chunk, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not read the deployment log");
  }
}
