import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { isDemoMode } from "@/lib/docker";
import pkg from "../../../../package.json";

export const dynamic = "force-dynamic";

/** Unauthenticated liveness probe (Docker HEALTHCHECK). Reveals nothing sensitive. */
export async function GET() {
  let ok = true;
  try {
    getDb().$client.prepare("SELECT 1").get();
  } catch {
    ok = false;
  }
  return NextResponse.json(
    { ok, version: pkg.version, demo: isDemoMode() },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
