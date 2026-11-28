import { getInstanceSettings } from "@/lib/db/settings";
import { GeneralSettings } from "@/components/settings/general-settings";
import { SettingsPage } from "@/components/settings/settings-page";

export const dynamic = "force-dynamic";

export const metadata = { title: "Settings" };

/** Settings / General. The h1 stays "Settings" (sidebar + e2e rely on it). */
export default async function SettingsGeneralPage() {
  const s = await getInstanceSettings();
  return (
    <SettingsPage title="Settings" description="Your Home's name and the line under the greeting.">
      <GeneralSettings
        settings={{
          title: s.title,
          slogan: s.slogan,
          accent: s.accent,
          logoType: s.logoType,
          logoPreset: s.logoPreset,
          hasLogoUpload: Boolean(s.logoFile),
        }}
      />
    </SettingsPage>
  );
}
