import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, isAuthError, parseBody } from "@/lib/api/http";
import { verifySchema } from "@/lib/integrations/service";
import { CLOUDFLARE_PERMISSIONS, TOKEN_PAGES, verifyIntegration } from "@/lib/integrations/verify";

export const dynamic = "force-dynamic";

/**
 * Verify a credential WITHOUT saving it.
 * Body: { kind, token?, baseUrl?, mode? }.
 * 200 { ok: true, account, scopes, warnings, baseUrl, tokenPage }
 * 4xx/5xx { ok: false, error, code, hint?, missingScopes?, field?, tokenPage }
 */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, verifySchema);
  if ("response" in body) return body.response;
  const tokenPage = TOKEN_PAGES[body.data.kind](body.data.baseUrl ?? undefined);
  try {
    const res = await verifyIntegration(body.data);
    if (res.ok) {
      return NextResponse.json({
        ok: true,
        account: res.account,
        scopes: res.scopes,
        warnings: res.warnings,
        baseUrl: res.baseUrl,
        tokenPage,
        ...(body.data.kind === "cloudflare" ? { requiredPermissions: CLOUDFLARE_PERMISSIONS } : {}),
      });
    }
    const e = res.error;
    return NextResponse.json(
      {
        ok: false,
        error: e.message,
        code: e.code,
        ...(e.hint ? { hint: e.hint } : {}),
        ...(e.missingScopes ? { missingScopes: e.missingScopes } : {}),
        ...(e.code === "bad_token" || e.code === "missing_scopes" ? { field: "token" } : e.code === "bad_base_url" ? { field: "baseUrl" } : {}),
        tokenPage,
      },
      { status: e.status },
    );
  } catch (err) {
    console.error("integration verify failed", err);
    return errorJson(500, "Verification failed unexpectedly.", { code: "internal" });
  }
}
