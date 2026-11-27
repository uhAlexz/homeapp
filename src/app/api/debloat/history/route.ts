import { NextResponse, type NextRequest } from "next/server";
import { isAuthError, requireApiUser } from "@/lib/auth/guards";
import { listCleanupHistory, type HistoryResponse } from "../service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;
  const response: HistoryResponse = { entries: await listCleanupHistory() };
  return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
}
