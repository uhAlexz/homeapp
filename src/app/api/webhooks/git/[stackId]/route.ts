import { NextResponse, type NextRequest } from "next/server";
import { errorJson } from "@/lib/api/http";
import { handleGitWebhook } from "@/lib/git/webhook";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ stackId: string }>;
}

/**
 * Provider → Home push hook. No session: the webhook secret is the credential
 * (verified constant-time per provider signature scheme). The proxy does not
 * intercept /api, so this is reachable without a cookie.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const { stackId } = await ctx.params;
  const payload = await req.text();
  const h = req.headers;
  const outcome = await handleGitWebhook(stackId, {
    payload,
    headers: {
      event:
        h.get("x-github-event") ??
        h.get("x-gitea-event") ??
        h.get("x-forgejo-event") ??
        h.get("x-gitlab-event") ??
        h.get("x-gitbucket-event"),
      githubSignature: h.get("x-hub-signature-256"),
      giteaSignature: h.get("x-gitea-signature") ?? h.get("x-forgejo-signature"),
      gitlabToken: h.get("x-gitlab-token"),
    },
  });

  if (outcome.status === 200) {
    return NextResponse.json({ ok: true, deploymentId: outcome.deploymentId });
  }
  if (outcome.status === 202) {
    return NextResponse.json({ ignored: true, reason: outcome.reason }, { status: 202 });
  }
  return errorJson(outcome.status, outcome.error, { code: outcome.code, ...(outcome.hint ? { hint: outcome.hint } : {}) });
}
