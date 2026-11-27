import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { assertSameOrigin, sessionCookieOptions, SESSION_COOKIE } from "@/lib/auth/guards";
import {
  completeOnboarding,
  SetupConflictError,
} from "@/lib/auth/onboarding";
import { LOGO_PRESETS } from "@/lib/constants";
import { ensureDemoSeed } from "@/lib/demo/seed";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_-]{3,32}$/, "Username must be 3-32 characters: a-z, 0-9, _ or -"),
  password: z.string().min(10, "Password must be at least 10 characters"),
  title: z.string().trim().min(1).max(40),
  slogan: z.string().max(120),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  logoPreset: z.enum(LOGO_PRESETS),
  loginMessage: z.string().max(200),
});

export async function POST(req: NextRequest) {
  const forbidden = assertSameOrigin(req);
  if (forbidden) return forbidden;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    const { token } = await completeOnboarding(parsed.data);
    await ensureDemoSeed();
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(req));
    return res;
  } catch (err) {
    if (err instanceof SetupConflictError) {
      return NextResponse.json({ error: "Home is already set up" }, { status: 409 });
    }
    console.error("onboarding failed", err);
    return NextResponse.json({ error: "Setup failed" }, { status: 500 });
  }
}
