import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { deleteEntry, deleteFileSchema } from "@/lib/files/service";

export const dynamic = "force-dynamic";

/** { stack|volume, path, recursive? } — delete a file or an empty folder (`recursive: true` for non-empty dirs). */
export async function DELETE(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  await ensureDemoSeed();
  const body = await parseBody(req, deleteFileSchema);
  if ("response" in body) return body.response;
  const { stack, volume, path, recursive } = body.data;
  try {
    return NextResponse.json(await deleteEntry({ stack, volume }, path, { recursive }));
  } catch (err) {
    return handleError(err, "Could not delete the entry");
  }
}
