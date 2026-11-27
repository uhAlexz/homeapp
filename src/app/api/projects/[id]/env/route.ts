import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import {
  getProjectEnv,
  putEnvSchema,
  putProjectEnv,
  ServiceError,
} from "@/lib/projects/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, ctx: Ctx) {
  const auth = await requireApiUser(_req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;

  try {
    const env = await getProjectEnv(id);
    return NextResponse.json(env, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("project env read failed", err);
    return NextResponse.json({ error: "Could not read the environment file" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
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
  const parsed = putEnvSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    const env = await putProjectEnv(id, parsed.data.vars, { userId: auth.id });
    return NextResponse.json(env);
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("project env write failed", err);
    return NextResponse.json({ error: "Could not save the environment file" }, { status: 500 });
  }
}
