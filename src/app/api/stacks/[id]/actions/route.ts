import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { writeAudit } from "@/lib/db/audit";
import { enqueueDeployment, toDeploymentView } from "@/lib/deploy/engine";
import { getStackOr404 } from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

const schema = z.object({
  action: z.enum(["up", "down", "pull", "restart", "redeploy"]),
  /** For down: also remove the stack's named volumes. */
  removeVolumes: z.boolean().optional(),
});

/** Enqueue a compose action as a deployment. 202 { deployment }. Tail it via /api/deployments/:id/log. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, schema);
  if ("response" in body) return body.response;
  try {
    const stack = await getStackOr404(id);
    const deployment = await enqueueDeployment({
      stackId: stack.id,
      trigger: "manual",
      action: body.data.action,
      meta: { removeVolumes: body.data.action === "down" && body.data.removeVolumes === true },
    });
    await writeAudit({
      userId: auth.id,
      action: "deployment.enqueue",
      target: stack.name,
      details: { stackId: stack.id, deploymentId: deployment.id, action: body.data.action, removeVolumes: !!body.data.removeVolumes },
    });
    return NextResponse.json({ deployment: toDeploymentView(deployment) }, { status: 202 });
  } catch (err) {
    return handleError(err, "Could not start the action");
  }
}
