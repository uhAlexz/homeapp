import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { writeAudit } from "@/lib/db/audit";
import { enqueueDeployment, toDeploymentView } from "@/lib/deploy/engine";
import { createStack, createStackSchema, loadProjectDetail, toStackView } from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Stacks of a project (id or slug), each with its live summary. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const detail = await loadProjectDetail(id);
    return NextResponse.json({ stacks: detail.stacks }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the stacks");
  }
}

/**
 * Add a stack. Body: { source: "inline", name?, compose, env?, deploy? } |
 * { source: "template", name?, templateId, compose, env?, mounts?, deploy? } |
 * { source: "local", name?, composePath?, composeProject? }.
 * Managed stacks enqueue a 'create' deployment unless deploy === false.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, createStackSchema);
  if ("response" in body) return body.response;
  try {
    const stack = await createStack(id, body.data, { userId: auth.id });
    let deployment = null;
    if (body.data.source !== "local" && body.data.deploy !== false) {
      deployment = await enqueueDeployment({
        stackId: stack.id,
        trigger: body.data.source === "template" ? "template" : "create",
        action: "deploy",
      });
      await writeAudit({ userId: auth.id, action: "deployment.enqueue", target: stack.name, details: { stackId: stack.id, deploymentId: deployment.id, action: "deploy" } });
    }
    return NextResponse.json(
      { stack: toStackView(stack), deployment: deployment ? toDeploymentView(deployment) : null },
      { status: 201 },
    );
  } catch (err) {
    return handleError(err, "Could not create the stack");
  }
}
