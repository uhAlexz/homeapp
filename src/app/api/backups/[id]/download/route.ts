import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { resolveBackupDownload } from "@/lib/backups/service";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Streams the .tar.gz archive (Content-Disposition: attachment). The stored
 * path is confined to the backup dir by resolveArchivePath. 404 when the file
 * is gone, 400 when the backup has no archive.
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  try {
    const target = await resolveBackupDownload(id);
    const stream = Readable.toWeb(createReadStream(target.filePath)) as ReadableStream;
    return new NextResponse(stream, {
      headers: {
        ...NO_STORE,
        "Content-Type": "application/gzip",
        "Content-Length": String(target.size),
        "Content-Disposition": `attachment; filename="${target.fileName.replace(/["\\]/g, "_")}"`,
      },
    });
  } catch (err) {
    return handleError(err, "Could not download the backup");
  }
}
