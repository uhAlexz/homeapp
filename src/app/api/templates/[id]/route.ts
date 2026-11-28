import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { getTemplate } from "@/lib/templates/catalog";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * ?domain=&email=&username= → { template: TemplateDetail } where template.setup is the
 * wizard schema { env, domains, mounts, services, compose, warnings }. Generated secrets are
 * fresh on every request; the wizard posts the edited values to POST /api/projects (type "template").
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const q = req.nextUrl.searchParams;
  try {
    const template = await getTemplate(id, {
      resolve: {
        domain: q.get("domain") || undefined,
        email: q.get("email") || undefined,
        username: q.get("username") || auth.username,
      },
    });
    return NextResponse.json({ template }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the template");
  }
}
