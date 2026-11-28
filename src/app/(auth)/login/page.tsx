import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { getInstanceSettings } from "@/lib/db/settings";
import { SESSION_COOKIE, getSessionUser } from "@/lib/auth/session";
import { AUTH_GLASS, AuthScreen } from "@/components/auth/auth-screen";
import { LoginForm, type LoginNotice } from "@/components/login-form";
import { Logo } from "@/components/logo";
import { Wallpaper } from "@/components/wallpaper";

export const dynamic = "force-dynamic";

export const metadata = { title: "Sign in" };

type SearchParams = Record<string, string | string[] | undefined>;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  // `next` is validated client-side (safeNextPath) before it's used.
  const next = first(params.next) ?? null;
  const notice: LoginNotice =
    first(params.changed) === "1" ? "changed" : first(params.expired) === "1" ? "expired" : null;

  const db = getDb();
  const existing = await db.select({ username: users.username }).from(users).limit(2);
  if (existing.length === 0) redirect("/onboarding");
  // Single-admin installs skip username typing: the form pre-fills it and
  // focuses the password field behind a recent-account tile.
  const account = existing.length === 1 ? { username: existing[0].username } : null;

  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (await getSessionUser(token)) redirect("/");

  const settings = await getInstanceSettings();

  return (
    <AuthScreen>
      <Wallpaper value={settings.loginBackground} />
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        <Logo
          logoType={settings.logoType}
          logoPreset={settings.logoPreset}
          accent={settings.accent}
          size="lg"
          className="size-16 rounded-[22%] shadow-[0_12px_40px_-12px_rgb(0_0_0/0.8)]"
        />
        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-balance text-white">{settings.title}</h1>
        <p className="mt-2 text-sm text-pretty text-white/70">
          {settings.slogan || "Welcome back. Sign in to continue."}
        </p>

        <div className={`${AUTH_GLASS} mt-8 w-full p-5 text-left sm:p-6`}>
          {settings.loginMessage ? (
            <p className="mb-5 rounded-xl border border-white/10 bg-black/25 px-3.5 py-2.5 text-sm text-pretty text-white/80">
              {settings.loginMessage}
            </p>
          ) : null}
          <LoginForm next={next} notice={notice} account={account} />
        </div>
      </div>
    </AuthScreen>
  );
}
