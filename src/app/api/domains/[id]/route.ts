import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { deleteDomain, updateDomain, updateDomainSchema } from "@/lib/domains/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Body: { path?, hostPort?, funnel? } → { domain, deployment|null }.
 * Provider decides what's editable: path everywhere, hostPort for port/Tailscale
 * (republishes via a redeploy → deployment set, status "pending"), funnel for
 * Tailscale only. Cloudflare path changes rebuild the tunnel ingress live.
 */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, updateDomainSchema);
  if ("response" in body) return body.response;
  try {
    const result = await updateDomain(id, body.data, { userId: auth.id });
    return NextResponse.json(result);
  } catch (err) {
    return handleError(err, "Could not update the domain");
  }
}

/**
 * { ok: true }. Provider cleanup happens inside the service: Cloudflare removes
 * the tunnel CNAME + ingress rule, Tailscale removes the serve entry, a host
 * port domain unpublishes the compose binding (managed stacks only).
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    await deleteDomain(id, { userId: auth.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleError(err, "Could not remove the domain");
  }
}
