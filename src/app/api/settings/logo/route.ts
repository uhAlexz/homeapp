import { NextResponse, type NextRequest } from "next/server";
import {
  isAuthError,
  requireApiUser,
  assertSameOrigin,
} from "@/lib/auth/guards";
import { getInstanceSettings, setLogoUpload, updateInstanceSettings } from "@/lib/db/settings";
import { LOGO_PRESETS, type LogoPreset } from "@/lib/constants";
import { deleteUpload, MAX_UPLOAD_BYTES, saveUploadImage, UploadError } from "@/lib/uploads";

export const dynamic = "force-dynamic";

/** Upload a logo image (multipart `file`). Responds with the updated settings. */
export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Expected multipart form data" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing file" }, { status: 400 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "File is larger than 8 MB" }, { status: 413 });
  }
  const data = Buffer.from(await file.arrayBuffer());

  try {
    const stored = saveUploadImage(file.name, data);
    const previous = await setLogoUpload(stored);
    deleteUpload(previous);
    const settings = await getInstanceSettings();
    return NextResponse.json({ ok: true, settings });
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("logo upload failed", err);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}

/**
 * Remove the uploaded logo: switch back to the stored preset icon (or the default) and delete
 * the file from disk. Responds with the updated settings. A no-op when no upload is stored.
 */
export async function DELETE(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  const before = await getInstanceSettings();
  if (!before.logoFile && before.logoType !== "upload") {
    return NextResponse.json({ ok: true, settings: before });
  }
  const preset: LogoPreset = (LOGO_PRESETS as readonly string[]).includes(before.logoPreset ?? "")
    ? (before.logoPreset as LogoPreset)
    : "house";
  // Setting a preset also clears logo_type/logo_file.
  const settings = await updateInstanceSettings({ logoPreset: preset });
  deleteUpload(before.logoFile);
  return NextResponse.json({ ok: true, settings });
}
