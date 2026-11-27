import { requireUser } from "@/lib/auth/guards";
import { AccountSettings } from "@/components/settings/account-settings";
import { SettingsPage } from "@/components/settings/settings-page";

export const dynamic = "force-dynamic";

export const metadata = { title: "Account" };

export default async function SettingsAccountPage() {
  const user = await requireUser();
  return (
    <SettingsPage title="Account" description="Your admin account and password.">
      <AccountSettings username={user.username} />
    </SettingsPage>
  );
}
