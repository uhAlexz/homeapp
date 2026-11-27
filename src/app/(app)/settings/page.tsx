import { getInstanceSettings } from "@/lib/db/settings";
import { SettingsForm } from "@/components/settings/settings-form";

export const dynamic = "force-dynamic";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const s = await getInstanceSettings();
  return (
    <SettingsForm
      settings={{
        title: s.title,
        slogan: s.slogan,
        accent: s.accent,
        logoType: s.logoType,
        logoPreset: s.logoPreset,
        hasLogoUpload: Boolean(s.logoFile),
        loginBackground: s.loginBackground,
        loginMessage: s.loginMessage,
      }}
      demoMode={process.env.HOME_DEMO_MODE === "true"}
    />
  );
}
