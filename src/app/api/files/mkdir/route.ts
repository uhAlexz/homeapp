import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { makeDirectory, mkdirSchema } from "@/lib/files/service";

export const dynamic = "force-dynamic";

/** { stack|volume, path, name } — create a folder inside `path`. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  await ensureDemoSeed();
  const body = await parseBody(req, mkdirSchema);
  if ("response" in body) return body.response;
  const { stack, volume, path, name } = body.data;
  try {
    return NextResponse.json(await makeDirectory({ stack, volume }, path, name));
  } catch (err) {
    return handleError(err, "Could not create the folder");
  }
}
