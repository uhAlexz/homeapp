import { requireUser } from "@/lib/auth/guards";
import { getInstanceSettings } from "@/lib/db/settings";
import { parseGridPrefs } from "@/lib/grid-prefs";
import { Logo } from "@/components/logo";
import { HomeDesktop } from "@/components/home/home-desktop";
import { HomeGreeting } from "@/components/home/greeting";
import { GettingStarted } from "@/components/tour/getting-started";
import { getGettingStartedStatus } from "@/components/tour/getting-started-data";

export const dynamic = "force-dynamic";

/** Server-local hour, used for the greeting's first paint (the client corrects it after hydration). */
function currentHour(): number {
  return new Date().getHours();
}

/**
 * Umbrel-style Home: logo + greeting, a row of glass widgets, the app grid and a search pill.
 * The dock (rendered by the layout) floats over the bottom, so the page reserves room for it.
 */
export default async function HomePage() {
  const user = await requireUser();
  const settings = await getInstanceSettings();
  const gettingStarted = await getGettingStartedStatus();

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-center px-4 outline-none sm:px-6"
      style={{
        paddingTop: "calc(env(safe-area-inset-top) + clamp(2.5rem, 7vh, 6.5rem))",
        // Dock height + its bottom offset (or the safe area, whichever is larger) + 24px breathing room.
        paddingBottom:
          "calc(var(--dock-height, 72px) + max(var(--dock-offset, 0.75rem), env(safe-area-inset-bottom)) + 1.5rem)",
      }}
    >
      <header data-tour="greeting" className="flex flex-col items-center text-center">
        <Logo
          logoType={settings.logoType}
          logoPreset={settings.logoPreset}
          accent={settings.accent}
          size="lg"
          className="shadow-[0_8px_32px_-8px_rgb(0_0_0/0.6)]"
        />
        {/* The instance title names the page for assistive tech; the greeting is the visual heading. */}
        <h1 className="sr-only">{settings.title}</h1>
        <HomeGreeting username={user.username} serverHour={currentHour()} className="mt-4 short:mt-3 md:short:text-4xl" />
        {settings.slogan ? (
          <p className="mt-2 text-sm text-white/60 [text-shadow:0_1px_3px_rgb(0_0_0/0.5)]">
            {settings.slogan}
          </p>
        ) : null}
      </header>

      {/* First-run checklist + spotlight tour; hidden once dismissed or everything is done. */}
      <GettingStarted status={gettingStarted} />

      <HomeDesktop gridPrefs={parseGridPrefs(settings.gridPrefs)} />
    </main>
  );
}
