import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import { errorJson, guard, handleError, NO_STORE } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { deleteStack, deleteStackSchema, listStacks, loadProjectDetail, resolveProject } from "@/lib/stacks/service";
import {
  deleteProject,
  ServiceError,
  updateProject,
  updateProjectSchema,
} from "@/lib/projects/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Project detail by id or slug: group (containers, status), stacks with summaries + latest deployments. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  await ensureDemoSeed();
  try {
    return NextResponse.json(await loadProjectDetail(id), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the project");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = updateProjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    const project = await updateProject(id, parsed.data, { userId: auth.id });
    return NextResponse.json({ project });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("project update failed", err);
    return NextResponse.json({ error: "Could not update the project" }, { status: 500 });
  }
}

/**
 * Remove the project from Home. Options via JSON body or query
 * ({ down?: boolean, removeVolumes?: boolean } / ?down=1&removeVolumes=1):
 * every stack is deleted first (deleteStack: optional `compose down [--volumes]`,
 * managed files removed, local compose files never touched), then the project row.
 * Without options containers keep running and show up as detected groups.
 * 200 { ok: true, stacks: number }.
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;

  const q = req.nextUrl.searchParams;
  const flag = (v: string | null) => v === "1" || v === "true";
  let opts = { down: flag(q.get("down")), removeVolumes: flag(q.get("removeVolumes")) };
  const text = await req.text().catch(() => "");
  if (text.trim()) {
    try {
      const parsed = deleteStackSchema.safeParse(JSON.parse(text));
      if (parsed.success) {
        opts = { down: !!parsed.data.down || opts.down, removeVolumes: !!parsed.data.removeVolumes || opts.removeVolumes };
      }
    } catch {
      /* ignore malformed body; query flags still apply */
    }
  }

  try {
    const project = await resolveProject(id);
    const projectStacks = await listStacks(project.id);
    for (const stack of projectStacks) {
      try {
        await deleteStack(stack.id, opts, { userId: auth.id });
      } catch (err) {
        if (err instanceof ServiceError) {
          return errorJson(err.status, `Could not delete the stack ${stack.name}: ${err.message}`, {
            code: err.code,
            hint: err.hint ?? "Fix the problem and delete the project again. Stacks deleted so far stay deleted.",
          });
        }
        throw err;
      }
    }
    await deleteProject(project.id, { userId: auth.id });
    return NextResponse.json({ ok: true, stacks: projectStacks.length });
  } catch (err) {
    return handleError(err, "Could not delete the project");
  }
}
