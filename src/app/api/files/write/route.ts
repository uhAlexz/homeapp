import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { writeFile, writeFileSchema } from "@/lib/files/service";

export const dynamic = "force-dynamic";

/** { stack|volume, path, content } — create/overwrite with mkdir -p semantics. */
export async function PUT(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  await ensureDemoSeed();
  const body = await parseBody(req, writeFileSchema);
  if ("response" in body) return body.response;
  const { stack, volume, path, content } = body.data;
  try {
    return NextResponse.json(await writeFile({ stack, volume }, path, content));
  } catch (err) {
    return handleError(err, "Could not save the file");
  }
}
