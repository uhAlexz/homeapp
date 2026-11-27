import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import { getDocker } from "@/lib/docker";
import { dockerErrorResponse } from "../errors";
import { cleanupBodySchema, runCleanup, type CleanupResponse } from "../service";

export const dynamic = "force-dynamic";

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
  const parsed = cleanupBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  const docker = getDocker();
  try {
    const outcome = await runCleanup({
      client: docker,
      selection: parsed.data.selection,
      userId: auth.id,
    });
    if (!outcome.ok) {
      return NextResponse.json(
        { error: "Nothing to clean up. The selected items are already gone.", plan: outcome.plan },
        { status: 409 },
      );
    }
    const response: CleanupResponse = { result: outcome.result, plan: outcome.plan, auditId: outcome.auditId };
    return NextResponse.json(response);
  } catch (err) {
    return dockerErrorResponse(docker, err);
  }
}
