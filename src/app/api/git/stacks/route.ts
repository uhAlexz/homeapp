import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { listGitStacks } from "@/lib/git/service";

export const dynamic = "force-dynamic";

/** Every git-sourced stack across projects, with its latest deployment (Git module page). */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  await ensureDemoSeed();
  try {
    return NextResponse.json({ stacks: await listGitStacks() }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the git stacks");
  }
}
