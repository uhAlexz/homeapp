import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError } from "@/lib/api/http";
import { checkDomain } from "@/lib/domains/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Re-verify the domain against reality → { domain, checks }.
 * Probes per provider: port → the host port is published on a stack container;
 * tailscale → the serve entry exists and targets the right host port;
 * cloudflare → { dns, ingress, connector }. Status/lastError are updated and
 * returned on the domain.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json(await checkDomain(id, { userId: auth.id }));
  } catch (err) {
    return handleError(err, "Could not check the domain");
  }
}
