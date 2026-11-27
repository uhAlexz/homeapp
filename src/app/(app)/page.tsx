import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { DashboardContent } from "@/components/dashboard-content";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requireUser();
  const settings = await getInstanceSettings();

  return (
    <DashboardContent
      username={user.username}
      title={settings.title}
      slogan={settings.slogan}
    />
  );
}
