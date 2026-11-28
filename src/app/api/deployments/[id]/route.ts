import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { getDb } from "@/lib/db/client";
import { deployments } from "@/lib/db/schema";
import { toDeploymentView } from "@/lib/deploy/engine";
import { getStackOr404, toStackView } from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { deployment: DeploymentView, stack } */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const [row] = await getDb().select().from(deployments).where(eq(deployments.id, id)).limit(1);
    if (!row) return errorJson(404, "Deployment not found.", { code: "not_found" });
    const stack = await getStackOr404(row.stackId);
    return NextResponse.json({ deployment: toDeploymentView(row), stack: toStackView(stack) }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the deployment");
  }
}
