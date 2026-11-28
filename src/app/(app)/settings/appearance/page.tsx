import { getInstanceSettings } from "@/lib/db/settings";
import { parseGridPrefs } from "@/lib/grid-prefs";
import { AppearanceSettings } from "@/components/settings/appearance-settings";
import { SettingsPage } from "@/components/settings/settings-page";

export const dynamic = "force-dynamic";

export const metadata = { title: "Appearance" };

export default async function SettingsAppearancePage() {
  const s = await getInstanceSettings();
  return (
    <SettingsPage title="Appearance" description="Logo, accent, wallpaper and the login screen.">
      <AppearanceSettings
        settings={{
          accent: s.accent,
          logoType: s.logoType,
          logoPreset: s.logoPreset,
          hasLogoUpload: Boolean(s.logoFile),
          loginBackground: s.loginBackground,
          loginMessage: s.loginMessage,
          gridPrefs: parseGridPrefs(s.gridPrefs),
        }}
      />
    </SettingsPage>
  );
}
