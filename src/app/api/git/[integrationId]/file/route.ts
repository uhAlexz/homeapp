import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { providerForIntegration } from "../../provider";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ integrationId: string }>;
}

const PREVIEW_LINES = 200;

/** GET ?repo=&ref=&path= → file preview (first 200 lines) + size. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { integrationId } = await ctx.params;
  const repo = req.nextUrl.searchParams.get("repo") ?? "";
  const ref = req.nextUrl.searchParams.get("ref") ?? "";
  const path = req.nextUrl.searchParams.get("path") ?? "";
  try {
    const { provider } = await providerForIntegration(integrationId);
    const file = await provider.getFile(repo, path, ref || undefined);
    const lines = file.content.split("\n");
    return NextResponse.json(
      {
        path: file.path,
        ref: file.ref,
        size: file.size,
        preview: lines.slice(0, PREVIEW_LINES).join("\n"),
        truncated: lines.length > PREVIEW_LINES,
        totalLines: lines.length,
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    return handleError(err, "Could not read the file");
  }
}
