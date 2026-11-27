import { NextResponse, type NextRequest } from "next/server";
import {
  isAuthError,
  requireApiUser,
  assertSameOrigin,
} from "@/lib/auth/guards";
import { setLogoUpload } from "@/lib/db/settings";
import { deleteUpload, MAX_UPLOAD_BYTES, saveUploadImage, UploadError } from "@/lib/uploads";

export const dynamic = "force-dynamic";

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
    return NextResponse.json({ error: "File is larger than 1 MB" }, { status: 413 });
  }
  const data = Buffer.from(await file.arrayBuffer());

  try {
    const stored = saveUploadImage(file.name, data);
    const previous = await setLogoUpload(stored);
    deleteUpload(previous);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("logo upload failed", err);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
