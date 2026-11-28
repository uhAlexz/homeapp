import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { providerForIntegration } from "../../provider";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ integrationId: string }>;
}

/** GET ?repo=owner/name → branches. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { integrationId } = await ctx.params;
  const repo = req.nextUrl.searchParams.get("repo") ?? "";
  try {
    const { provider } = await providerForIntegration(integrationId);
    const branches = await provider.listBranches(repo);
    return NextResponse.json({ branches }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not list branches");
  }
}
