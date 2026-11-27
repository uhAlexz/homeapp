import type { ReactNode } from "react";
import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { Wallpaper } from "@/components/wallpaper";

export const dynamic = "force-dynamic";

/**
 * Umbrel-style Home shell for `/`: full-bleed wallpaper, no sidebar.
 * (Management pages live in the (app) group with the Dokploy-style sidebar.)
 */
export default async function DesktopLayout({ children }: { children: ReactNode }) {
  await requireUser();
  const settings = await getInstanceSettings();

  return (
    <div className="relative flex min-h-dvh flex-1 flex-col">
      <Wallpaper value={settings.loginBackground} />
      {children}
    </div>
  );
}
