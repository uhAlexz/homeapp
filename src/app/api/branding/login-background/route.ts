import { NextResponse } from "next/server";
import { getInstanceSettings, parseLoginBackground } from "@/lib/db/settings";
import { IMAGE_CONTENT_TYPES, readUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";

/** Public: the login wallpaper is shown before sign-in. */
export async function GET() {
  const settings = await getInstanceSettings();
  const bg = parseLoginBackground(settings.loginBackground);
  if (bg.kind !== "file") {
    return NextResponse.json({ error: "No uploaded background" }, { status: 404 });
  }
  const file = readUpload(bg.file);
  if (!file) {
    return NextResponse.json({ error: "Background file missing" }, { status: 404 });
  }
  return new NextResponse(new Uint8Array(file.data), {
    headers: {
      "Content-Type": IMAGE_CONTENT_TYPES[file.kind],
      "X-Content-Type-Options": "nosniff",
      // Callers version the URL (?v=<filename>) — a new upload is a new URL.
      "Cache-Control": "private, max-age=86400, immutable",
      ETag: `"${bg.file}-${settings.updatedAt.getTime()}"`,
    },
  });
}
