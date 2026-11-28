import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { checkGitStackForUpdates } from "@/lib/git/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** POST: fetch the remote head now; enqueue a deploy when it moved. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const result = await checkGitStackForUpdates(id, { userId: auth.id });
    return NextResponse.json(result);
  } catch (err) {
    return handleError(err, "Could not check for updates");
  }
}
