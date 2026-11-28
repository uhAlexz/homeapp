import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, handleError, isAuthError } from "@/lib/api/http";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { filesTargetSchema, MAX_UPLOAD_BYTES, saveUploads, type UploadFileInput } from "@/lib/files/service";

export const dynamic = "force-dynamic";

function baseName(name: string): string {
  const parts = name.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || name;
}

/** Multipart `?stack=<id>|volume=<name>&dir=<rel>` — each `files`/`file` field is written into `dir`. Max 10 MB/file. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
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
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorJson(400, "Expected multipart form data.", { code: "invalid_request" });
  }
  const files: UploadFileInput[] = [];
  for (const key of ["files", "file"]) {
    for (const value of form.getAll(key)) {
      if (!(value instanceof File)) continue;
      if (value.size > MAX_UPLOAD_BYTES) {
        return errorJson(413, `"${baseName(value.name)}" is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`, {
          code: "too_large",
          field: "files",
        });
      }
      files.push({ name: baseName(value.name), data: Buffer.from(await value.arrayBuffer()) });
    }
  }
  if (files.length === 0) {
    return errorJson(400, "No files in the upload. Send them as 'files' fields.", { code: "invalid_request", field: "files" });
  }
  try {
    return NextResponse.json(await saveUploads(parsed.data, sp.get("dir"), files));
  } catch (err) {
    return handleError(err, "Could not save the upload");
  }
}
