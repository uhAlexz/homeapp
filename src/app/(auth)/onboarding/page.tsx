import { redirect } from "next/navigation";
import { countUsers } from "@/lib/auth/onboarding";
import { getInstanceSettings } from "@/lib/db/settings";
import { AuthScreen } from "@/components/auth/auth-screen";
import { OnboardingWizard } from "@/components/onboarding-wizard";
import { DEFAULT_WALLPAPER, parseWallpaper } from "@/lib/wallpapers";

export const dynamic = "force-dynamic";

export const metadata = { title: "Set up Home" };

export default async function OnboardingPage() {
  if ((await countUsers()) > 0) redirect("/login");
  const settings = await getInstanceSettings();
  const wp = parseWallpaper(settings.loginBackground);
  return (
    <AuthScreen>
      {/* The wizard renders the wallpaper itself so step 2 previews the pick live. */}
      <OnboardingWizard initialWallpaper={wp.type === "preset" ? wp.preset : DEFAULT_WALLPAPER} />
    </AuthScreen>
  );
}
