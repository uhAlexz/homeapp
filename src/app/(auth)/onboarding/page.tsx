import { redirect } from "next/navigation";
import { countUsers } from "@/lib/auth/onboarding";
import { getInstanceSettings } from "@/lib/db/settings";
import { AuthScreen } from "@/components/auth/auth-screen";
import { getProviderCatalog } from "@/components/integrations/catalog";
import { OnboardingWizard } from "@/components/onboarding-wizard";
import { DEFAULT_WALLPAPER, parseWallpaper } from "@/lib/wallpapers";

export const dynamic = "force-dynamic";

export const metadata = { title: "Set up Home" };

export default async function OnboardingPage() {
  if ((await countUsers()) > 0) redirect("/login");
  const settings = await getInstanceSettings();
  const wp = parseWallpaper(settings.loginBackground);
  return (
    // Extra top room for the progress bar pinned above the wizard.
    <AuthScreen className="pt-[max(5.5rem,calc(env(safe-area-inset-top)_+_4rem))]">
      {/* The wizard renders the wallpaper itself so "Make it yours" previews the pick live. */}
      <OnboardingWizard
        initialWallpaper={wp.type === "preset" ? wp.preset : DEFAULT_WALLPAPER}
        catalog={getProviderCatalog()}
      />
    </AuthScreen>
  );
}
