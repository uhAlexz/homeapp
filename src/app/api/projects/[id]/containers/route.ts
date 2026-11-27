import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import { getDocker } from "@/lib/docker";
import { ServiceError, setProjectContainers, setContainersSchema } from "@/lib/projects/service";
import { dockerErrorResponse } from "@/app/api/debloat/errors";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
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
  const parsed = setContainersSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    await setProjectContainers(id, parsed.data.containerNames, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return dockerErrorResponse(getDocker(), err);
  }
}
