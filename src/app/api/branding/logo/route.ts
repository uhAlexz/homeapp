import { NextResponse } from "next/server";
import { getInstanceSettings } from "@/lib/db/settings";
import { IMAGE_CONTENT_TYPES, readUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";

/** Public: the login screen and onboarding need the logo before sign-in. */
export async function GET() {
  const settings = await getInstanceSettings();
  if (settings.logoType !== "upload" || !settings.logoFile) {
    return NextResponse.json({ error: "No uploaded logo" }, { status: 404 });
  }
  const file = readUpload(settings.logoFile);
  if (!file) {
    return NextResponse.json({ error: "Logo file missing" }, { status: 404 });
  }
  return new NextResponse(new Uint8Array(file.data), {
    headers: {
      "Content-Type": IMAGE_CONTENT_TYPES[file.kind],
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-cache",
      ETag: `"${settings.logoFile}-${settings.updatedAt.getTime()}"`,
    },
  });
}
