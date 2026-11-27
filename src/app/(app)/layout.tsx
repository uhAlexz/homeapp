import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { isDemoMode } from "@/lib/docker";
import { AppShell } from "@/components/shell/app-shell";
import { CommandMenuProvider } from "@/components/command-menu";

export const dynamic = "force-dynamic";

/** Management pages (projects, debloat, settings, modules): Dokploy-style sidebar shell. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const settings = await getInstanceSettings();
  // shadcn's SidebarProvider persists the desktop open/collapsed state in this cookie.
  const sidebarState = (await cookies()).get("sidebar_state")?.value;

  return (
    <CommandMenuProvider>
      <AppShell
        username={user.username}
        demoMode={isDemoMode()}
        defaultOpen={sidebarState !== "false"}
        brand={{
          title: settings.title,
          accent: settings.accent,
          logoType: settings.logoType,
          logoPreset: settings.logoPreset,
        }}
      >
        {children}
      </AppShell>
    </CommandMenuProvider>
  );
}
