import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { getInstanceSettings } from "@/lib/db/settings";
import { SESSION_COOKIE, getSessionUser } from "@/lib/auth/session";
import { AuthBackdrop } from "@/components/auth/auth-backdrop";
import { LoginForm } from "@/components/login-form";
import { Logo } from "@/components/logo";

export const dynamic = "force-dynamic";

export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  const db = getDb();
  const existing = await db.select({ id: users.id }).from(users).limit(1);
  if (existing.length === 0) redirect("/onboarding");

  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (await getSessionUser(token)) redirect("/");

  const settings = await getInstanceSettings();

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center p-4">
      <AuthBackdrop loginBackground={settings.loginBackground} />
      <div className="glass relative w-full max-w-sm rounded-[16px] p-8">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <Logo
            logoType={settings.logoType}
            logoPreset={settings.logoPreset}
            accent={settings.accent}
            size="lg"
          />
          <div>
            <h1 className="font-display text-2xl font-semibold text-foreground">
              {settings.title}
            </h1>
            {settings.slogan && (
              <p className="mt-0.5 text-sm text-muted-foreground">{settings.slogan}</p>
            )}
          </div>
          {settings.loginMessage && (
            <p className="rounded-lg border border-border bg-background/50 px-3 py-2 text-sm text-muted-foreground">
              {settings.loginMessage}
            </p>
          )}
        </div>
        <LoginForm />
      </div>
    </div>
  );
}
