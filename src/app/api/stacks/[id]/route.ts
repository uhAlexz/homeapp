import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import {
  deleteStack,
  deleteStackSchema,
  loadStackDetail,
  toStackView,
  updateStack,
  updateStackSchema,
} from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** { stack, project, summary, containers, deployments (10 most recent) } */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    return NextResponse.json(await loadStackDetail(id), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load the stack");
  }
}

/** Body: { name?, composePath? (local stacks only; null to detach) } */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const body = await parseBody(req, updateStackSchema);
  if ("response" in body) return body.response;
  try {
    const stack = await updateStack(id, body.data, { userId: auth.id });
    return NextResponse.json({ stack: toStackView(stack) });
  } catch (err) {
    return handleError(err, "Could not update the stack");
  }
}

/**
 * Remove the stack from Home. Options via JSON body or query:
 * { down?: boolean, removeVolumes?: boolean } (?down=1&removeVolumes=1).
 * Managed files are deleted; a local stack's compose file is never touched.
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  const q = req.nextUrl.searchParams;
  const flag = (v: string | null) => v === "1" || v === "true";
  let opts = { down: flag(q.get("down")), removeVolumes: flag(q.get("removeVolumes")) };
  const text = await req.text().catch(() => "");
  if (text.trim()) {
    try {
      const parsed = deleteStackSchema.safeParse(JSON.parse(text));
      if (parsed.success) opts = { down: !!parsed.data.down || opts.down, removeVolumes: !!parsed.data.removeVolumes || opts.removeVolumes };
    } catch {
      /* ignore malformed body; query flags still apply */
    }
  }
  try {
    const result = await deleteStack(id, opts, { userId: auth.id });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleError(err, "Could not delete the stack");
  }
}
