import { NextResponse, type NextRequest } from "next/server";
import {
  isAuthError,
  requireApiUser,
  assertSameOrigin,
} from "@/lib/auth/guards";
import {
  getInstanceSettings,
  settingsPatchSchema,
  updateInstanceSettings,
} from "@/lib/db/settings";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = settingsPatchSchema.partial().safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }
  const settings = await updateInstanceSettings(parsed.data);
  return NextResponse.json({ ok: true, settings });
}

export async function GET(req: NextRequest) {
  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;
  const settings = await getInstanceSettings();
  return NextResponse.json({ settings });
}
