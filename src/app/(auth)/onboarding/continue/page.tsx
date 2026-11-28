import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { AuthScreen } from "@/components/auth/auth-screen";
import { getProviderCatalog } from "@/components/integrations/catalog";
import { OnboardingWizard } from "@/components/onboarding-wizard";
import { DEFAULT_WALLPAPER, parseWallpaper } from "@/lib/wallpapers";

export const dynamic = "force-dynamic";

export const metadata = { title: "Set up Home" };

/**
 * Onboarding after the account step. The admin exists and this browser is signed in, so the
 * proxy would bounce /onboarding to Home; the wizard moves here (history.replaceState) right
 * after creating the account, and a reload resumes from the step saved in sessionStorage.
 * Without saved progress (e.g. a bookmarked URL) the wizard sends the user to Home.
 */
export default async function OnboardingContinuePage() {
  const user = await requireUser();
  const settings = await getInstanceSettings();
  const wp = parseWallpaper(settings.loginBackground);
  return (
    <AuthScreen className="pt-[max(5.5rem,calc(env(safe-area-inset-top)_+_4rem))]">
      <OnboardingWizard
        initialWallpaper={wp.type === "preset" ? wp.preset : DEFAULT_WALLPAPER}
        catalog={getProviderCatalog()}
        resume={{
          username: user.username,
          title: settings.title,
          slogan: settings.slogan,
          accent: settings.accent,
          logoPreset: settings.logoPreset,
        }}
      />
    </AuthScreen>
  );
}
