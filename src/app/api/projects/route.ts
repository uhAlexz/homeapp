import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { enqueueDeployment, toDeploymentView } from "@/lib/deploy/engine";
import { getDocker } from "@/lib/docker";
import { writeAudit } from "@/lib/db/audit";
import {
  createProject,
  createProjectSchema,
  loadGroups,
  type ProjectsOverview,
} from "@/lib/projects/service";
import {
  createProject as createEmptyProject,
  createProjectWithStack,
  MAX_COMPOSE_BYTES,
  MAX_ENV_BYTES,
  toStackView,
} from "@/lib/stacks/service";
import { dockerErrorResponse } from "@/app/api/debloat/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;

  // Lazily seed demo compose files/projects on first API touch.
  await ensureDemoSeed();

  const docker = getDocker();
  try {
    const overview: ProjectsOverview = await loadGroups();
    return NextResponse.json(overview, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return dockerErrorResponse(docker, err);
  }
}

const envField = z
  .union([
    z.string().max(MAX_ENV_BYTES),
    z.array(z.object({ key: z.string().min(1).max(256), value: z.string().max(8192) })).max(500),
  ])
  .optional();

const meta = {
  name: z.string().trim().min(1, "Name is required.").max(60),
  icon: z.string().trim().max(40).nullish(),
  description: z.string().trim().max(500).nullish(),
};

const postSchema = z.discriminatedUnion("type", [
  ...createProjectSchema.options,
  z.object({ type: z.literal("empty"), ...meta }),
  z.object({
    type: z.literal("inline"),
    ...meta,
    stackName: z.string().trim().min(1).max(60).optional(),
    compose: z.string().min(1, "Compose content is required.").max(MAX_COMPOSE_BYTES),
    env: envField,
    /** Default true: enqueue a 'create' deployment right away. */
    deploy: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("template"),
    ...meta,
    stackName: z.string().trim().min(1).max(60).optional(),
    templateId: z.string().trim().min(1).max(100),
    compose: z.string().min(1).max(MAX_COMPOSE_BYTES),
    env: envField,
    mounts: z.array(z.object({ filePath: z.string().min(1).max(300), content: z.string().max(MAX_COMPOSE_BYTES) })).max(50).optional(),
    deploy: z.boolean().optional(),
  }),
]);

export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;

  const body = await parseBody(req, postSchema);
  if ("response" in body) return body.response;
  const input = body.data;

  try {
    if (input.type === "folder" || input.type === "compose") {
      const project = await createProject(input, { userId: auth.id });
      return NextResponse.json({ project }, { status: 201 });
    }
    if (input.type === "empty") {
      const project = await createEmptyProject(input, { userId: auth.id });
      return NextResponse.json({ project, stacks: [] }, { status: 201 });
    }

    const { project, stack } = await createProjectWithStack(
      {
        name: input.name,
        icon: input.icon,
        description: input.description,
        stack:
          input.type === "inline"
            ? { source: "inline", name: input.stackName, compose: input.compose, env: input.env }
            : { source: "template", name: input.stackName, templateId: input.templateId, compose: input.compose, env: input.env, mounts: input.mounts },
      },
      { userId: auth.id },
    );
    let deployment = null;
    if (input.deploy !== false) {
      deployment = await enqueueDeployment({ stackId: stack.id, trigger: input.type === "template" ? "template" : "create", action: "deploy" });
      await writeAudit({ userId: auth.id, action: "deployment.enqueue", target: stack.name, details: { stackId: stack.id, deploymentId: deployment.id, action: "deploy" } });
    }
    return NextResponse.json(
      { project, stack: toStackView(stack), deployment: deployment ? toDeploymentView(deployment) : null },
      { status: 201 },
    );
  } catch (err) {
    return handleError(err, "Could not create the project");
  }
}

