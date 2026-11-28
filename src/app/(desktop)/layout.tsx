import type { ReactNode } from "react";
import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { Wallpaper } from "@/components/wallpaper";
import { CommandMenuProvider } from "@/components/command-menu";
import { Dock } from "@/components/dock/dock";
import { AccountMenu } from "@/components/home/account-menu";
import { SkipLink } from "@/components/shell/skip-link";

export const dynamic = "force-dynamic";

/**
 * Umbrel-style Home shell for `/`: full-bleed wallpaper, no sidebar, a glass dock and a
 * small account button top-right. (Management pages live in the (app) group.)
 */
export default async function DesktopLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const settings = await getInstanceSettings();

  return (
    <div className="relative flex min-h-dvh flex-1 flex-col text-white">
      <SkipLink />
      <Wallpaper value={settings.loginBackground} />
      <CommandMenuProvider>
        <AccountMenu username={user.username} />
        {children}
        <Dock variant="home" />
      </CommandMenuProvider>
    </div>
  );
}
