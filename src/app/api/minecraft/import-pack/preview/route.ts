import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, handleError, isAuthError } from "@/lib/api/http";
import { MAX_PACK_BYTES, previewMinecraftPack } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

/**
 * Multipart `file` — inspect a modpack zip without touching a server.
 * `.mrpack` → `{ kind: "mrpack", name, files: [{path, bytes, source, skip?}],
 * suggested? }`; Prism/MMC exports → `{ kind: "mmc", name, suggested, files }`.
 * `skip` explains why a file would be left out ("client-side only").
 */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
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
    const preview = previewMinecraftPack(Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ preview });
  } catch (err) {
    return handleError(err, "Could not read the modpack");
  }
}
