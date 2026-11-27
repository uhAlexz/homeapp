import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { getDocker } from "@/lib/docker";
import {
  createProject,
  createProjectSchema,
  loadGroups,
  ServiceError,
  type ProjectsOverview,
} from "@/lib/projects/service";
import { dockerErrorResponse } from "@/app/api/debloat/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireApiUser(req);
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

export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = createProjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    const project = await createProject(parsed.data, { userId: auth.id });
    return NextResponse.json({ project }, { status: 201 });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("project create failed", err);
    return NextResponse.json({ error: "Could not create the project" }, { status: 500 });
  }
}
