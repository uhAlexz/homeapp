import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { providerForIntegration } from "../../provider";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ integrationId: string }>;
}

/** Paginated repo list for the picker's combobox (?q= filters, ?page=). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { integrationId } = await ctx.params;
  try {
    const { provider } = await providerForIntegration(integrationId);
    const q = req.nextUrl.searchParams.get("q") ?? undefined;
    const page = req.nextUrl.searchParams.get("page") ?? undefined;
    const out = await provider.listRepositories(page, q);
    return NextResponse.json(
      {
        repos: out.items,
        nextPage: out.nextCursor ?? null,
        provider: { kind: provider.kind, name: provider.displayName },
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    return handleError(err, "Could not list repositories");
  }
}
