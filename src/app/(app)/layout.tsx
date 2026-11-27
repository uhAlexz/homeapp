import type { ReactNode } from "react";
import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { AppShell } from "@/components/shell/app-shell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const settings = await getInstanceSettings();

  return (
    <AppShell
      username={user.username}
      brand={{
        title: settings.title,
        accent: settings.accent,
        logoType: settings.logoType,
        logoPreset: settings.logoPreset,
      }}
    >
      {children}
    </AppShell>
  );
}
