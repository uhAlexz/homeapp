import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { filesTargetSchema, listFiles } from "@/lib/files/service";

export const dynamic = "force-dynamic";

/** { entries: [{ name, type: 'file'|'dir', bytes, mtime }], path, target } — dirs first. */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  await ensureDemoSeed();
  const sp = req.nextUrl.searchParams;
  const parsed = filesTargetSchema.safeParse({
    stack: sp.get("stack") ?? undefined,
    volume: sp.get("volume") ?? undefined,
  });
  if (!parsed.success) {
    return errorJson(400, parsed.error.issues[0]?.message ?? "Provide exactly one of stack or volume.", {
      code: "invalid_request",
      field: "stack",
    });
  }
  try {
    return NextResponse.json(await listFiles(parsed.data, sp.get("path")), { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not list files");
  }
}
