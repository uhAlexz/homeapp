import { getInstanceSettings } from "@/lib/db/settings";
import { AppearanceSettings } from "@/components/settings/appearance-settings";
import { SettingsPage } from "@/components/settings/settings-page";

export const dynamic = "force-dynamic";

export const metadata = { title: "Appearance" };

export default async function SettingsAppearancePage() {
  const s = await getInstanceSettings();
  return (
    <SettingsPage title="Appearance" description="Wallpaper, accent and the login screen.">
      <AppearanceSettings
        settings={{
          accent: s.accent,
          logoPreset: s.logoPreset,
          loginBackground: s.loginBackground,
          loginMessage: s.loginMessage,
        }}
      />
    </SettingsPage>
  );
}
