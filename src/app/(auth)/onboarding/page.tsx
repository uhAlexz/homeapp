import { redirect } from "next/navigation";
import { countUsers } from "@/lib/auth/onboarding";
import { getInstanceSettings } from "@/lib/db/settings";
import { AuthBackdrop } from "@/components/auth/auth-backdrop";
import { OnboardingWizard } from "@/components/onboarding-wizard";

export const dynamic = "force-dynamic";

export const metadata = { title: "Set up Home" };

export default async function OnboardingPage() {
  if ((await countUsers()) > 0) redirect("/login");
  const settings = await getInstanceSettings();
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center p-4 sm:p-6">
      <AuthBackdrop loginBackground={settings.loginBackground} />
      <OnboardingWizard />
    </div>
  );
}
