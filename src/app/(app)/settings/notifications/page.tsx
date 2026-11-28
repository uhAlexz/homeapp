import { requireUser } from "@/lib/auth/guards";
import { listChannels, listEvents } from "@/lib/notifications/service";
import { NotificationsSettings } from "@/components/settings/notifications-settings";
import { SettingsPage } from "@/components/settings/settings-page";

export const dynamic = "force-dynamic";

export const metadata = { title: "Notifications" };

export default async function SettingsNotificationsPage() {
  await requireUser();
  const [channels, events] = await Promise.all([listChannels(), listEvents({ limit: 50 })]);
  return (
    <SettingsPage
      title="Notifications"
      description="Deploys, backups, schedule runs, domain checks and image updates — sent where you look."
    >
      <NotificationsSettings initialChannels={channels} initialEvents={events} />
    </SettingsPage>
  );
}
