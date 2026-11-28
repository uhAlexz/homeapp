import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import { guard, handleError, NO_STORE } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { loadProjectDetail } from "@/lib/stacks/service";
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

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;

  try {
    await deleteProject(id, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("project delete failed", err);
    return NextResponse.json({ error: "Could not delete the project" }, { status: 500 });
  }
}
