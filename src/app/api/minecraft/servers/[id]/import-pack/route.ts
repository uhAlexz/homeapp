import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, handleError, isAuthError } from "@/lib/api/http";
import { importMinecraftPack, MAX_PACK_BYTES } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Multipart `file` — install a `.mrpack` onto this server. Downloads every
 * server-usable index file (client-only entries are skipped) plus the pack's
 * overrides into the server's data dir.
 * → `{ kind, imported, installed, skipped, failed, suggested? }`.
 * MMC/Prism exports return `kind: "mmc"` + `suggested` — they can't be applied
 * to an existing server, so `imported` is false.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorJson(400, "Expected multipart form data.", { code: "invalid_request" });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return errorJson(400, "Pick a modpack file (.mrpack or a Prism/MMC export zip).", {
      code: "invalid_request",
      field: "file",
    });
  }
  if (file.size > MAX_PACK_BYTES) {
    return errorJson(413, "The pack is larger than 300 MB.", { code: "file_too_large" });
  }
  try {
    const result = await importMinecraftPack(id, Buffer.from(await file.arrayBuffer()), { userId: auth.id });
    return NextResponse.json(result);
  } catch (err) {
    return handleError(err, "Could not import the modpack");
  }
}
