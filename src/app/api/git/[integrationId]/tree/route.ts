import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { providerForIntegration } from "../../provider";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ integrationId: string }>;
}

const COMPOSE_NAME = /(^|\/)(docker-)?compose\.ya?ml$/i;

/** GET ?repo=&ref= → yaml files, compose candidates first. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { integrationId } = await ctx.params;
  const repo = req.nextUrl.searchParams.get("repo") ?? "";
  const ref = req.nextUrl.searchParams.get("ref") ?? "";
  try {
    const { provider } = await providerForIntegration(integrationId);
    const yaml = await provider.listYamlFiles(repo, ref);
    const candidates = yaml.filter((p) => COMPOSE_NAME.test(p));
    const others = yaml.filter((p) => !COMPOSE_NAME.test(p));
    return NextResponse.json({ candidates, files: [...candidates, ...others] }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not read the repository tree");
  }
}
