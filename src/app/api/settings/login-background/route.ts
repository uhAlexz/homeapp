import { NextResponse, type NextRequest } from "next/server";
import {
  isAuthError,
  requireApiUser,
  assertSameOrigin,
} from "@/lib/auth/guards";
import {
  getInstanceSettings,
  parseLoginBackground,
  setLoginBackgroundUpload,
  updateInstanceSettings,
} from "@/lib/db/settings";
import { DEFAULT_WALLPAPER } from "@/lib/constants";
import { deleteUpload, MAX_UPLOAD_BYTES, saveUploadImage, UploadError } from "@/lib/uploads";
import { normalizeWallpaperId } from "@/lib/wallpapers";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  const contentType = req.headers.get("content-type") ?? "";

  // Preset selection arrives as JSON; image upload as multipart.
  if (contentType.includes("application/json")) {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const preset = (body as { preset?: string })?.preset;
    const id = typeof preset === "string" ? normalizeWallpaperId(preset) : null;
    if (!id) {
      return NextResponse.json({ error: "Unknown background preset" }, { status: 400 });
    }
    const before = parseLoginBackground((await getInstanceSettings()).loginBackground);
    const settings = await updateInstanceSettings({ loginBackgroundPreset: id });
    // A preset replaces an uploaded wallpaper: don't leave the old file behind.
    if (before.kind === "file") deleteUpload(before.file);
    return NextResponse.json({ ok: true, settings });
  }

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
    return NextResponse.json({ error: "File is larger than 1 MB" }, { status: 413 });
  }
  const data = Buffer.from(await file.arrayBuffer());

  try {
    const stored = saveUploadImage(file.name, data);
    const previous = await setLoginBackgroundUpload(stored);
    deleteUpload(previous);
    const settings = await getInstanceSettings();
    return NextResponse.json({ ok: true, settings });
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("login background upload failed", err);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}

/**
 * Remove the uploaded wallpaper: revert to the default preset and delete the file from disk.
 * Responds with the updated settings. A no-op when the wallpaper isn't an upload.
 */
export async function DELETE(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  const before = await getInstanceSettings();
  const parsed = parseLoginBackground(before.loginBackground);
  if (parsed.kind !== "file") {
    return NextResponse.json({ ok: true, settings: before });
  }
  const settings = await updateInstanceSettings({ loginBackgroundPreset: DEFAULT_WALLPAPER });
  deleteUpload(parsed.file);
  return NextResponse.json({ ok: true, settings });
}
