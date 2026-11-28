import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import { getDocker } from "@/lib/docker";
import { cleanupBodySchema, startCleanup } from "../service";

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
  const job = startCleanup({
    client: docker,
    selection: parsed.data.selection,
    userId: auth.id,
  });
  return NextResponse.json({ jobId: job.id }, { status: 202 });
}
