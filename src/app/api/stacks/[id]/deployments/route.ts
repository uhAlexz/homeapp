import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { toDeploymentView } from "@/lib/deploy/engine";
import { getStackOr404, listStackDeployments } from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { deployments: DeploymentView[] } newest first. ?limit= (1–200, default 30). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const limit = Number.parseInt(req.nextUrl.searchParams.get("limit") ?? "", 10);
  try {
    await getStackOr404(id);
    const rows = await listStackDeployments(id, { limit: Number.isFinite(limit) ? limit : undefined });
    return NextResponse.json({ deployments: rows.map(toDeploymentView) }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load deployments");
  }
}
