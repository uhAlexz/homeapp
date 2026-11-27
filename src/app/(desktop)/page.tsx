import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { DashboardContent } from "@/components/dashboard-content";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requireUser();
  const settings = await getInstanceSettings();

  return (
    // Temporary: v1 dashboard content until the Umbrel home (greeting, widgets, app grid, dock) lands.
    <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-8 md:px-8 md:py-12">
      <DashboardContent
        username={user.username}
        title={settings.title}
        slogan={settings.slogan}
      />
    </main>
  );
}
