import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE } from "@/lib/api/http";
import { listTemplates } from "@/lib/templates/catalog";

export const dynamic = "force-dynamic";

/** ?q=&tag= → { templates: TemplateSummary[], tags: string[], source: "live"|"cache"|"snapshot" } */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const q = req.nextUrl.searchParams;
  try {
    const result = await listTemplates({ query: q.get("q") ?? undefined, tag: q.get("tag") ?? undefined });
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load templates");
  }
}
