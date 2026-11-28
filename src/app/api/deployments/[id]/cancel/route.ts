import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { writeAudit } from "@/lib/db/audit";
import { cancelDeployment, toDeploymentView } from "@/lib/deploy/engine";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Cancel a queued or running deployment → { deployment }. 409 if it already finished. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const deployment = await cancelDeployment(id);
    await writeAudit({ userId: auth.id, action: "deployment.cancel", target: deployment.stackId, details: { deploymentId: id } });
    return NextResponse.json({ deployment: toDeploymentView(deployment) });
  } catch (err) {
    return handleError(err, "Could not cancel the deployment");
  }
}
