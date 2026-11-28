import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { createDomain, createDomainSchema, listProjectDomains } from "@/lib/domains/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * { domains: DomainView[], providers: DomainProvidersStatus } (src/lib/domains/types.ts).
 * Project by id or slug; providers drives the "Add domain" cards (zones, connector,
 * tailscale mode, Docker reachability).
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json(await listProjectDomains(id), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load domains");
  }
}

/**
 * Body { stackId, service, containerPort, provider: "cloudflare"|"tailscale"|"port",
 * hostname?, hostPort?, path?, funnel?, integrationId? } → 201 { domain, deployment|null }.
 * The deployment is set when publishing a host port redeploys the stack (port, and
 * Tailscale when it has to publish one); the domain stays "pending" until it finishes.
 * Errors carry { code, hint, field } — e.g. 409 duplicate_hostname / port_in_use,
 * 400 integration_required / socket_required / unmanaged_stack / network_missing.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, createDomainSchema);
  if ("response" in body) return body.response;
  try {
    const result = await createDomain(id, body.data, { userId: auth.id });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleError(err, "Could not add the domain");
  }
}
