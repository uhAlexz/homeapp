import { Button } from "@/components/ui/button";

export const metadata = { title: "Offline" };

/**
 * Precached by public/sw.js and served for failed navigations. Static on purpose (no DB):
 * the logo is the PWA icon, which the service worker also precaches, so it shows offline.
 */
export default function OfflinePage() {
  return (
    <main className="flex min-h-dvh flex-1 flex-col items-center justify-center bg-black px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/192" alt="" width={64} height={64} className="size-16 rounded-[22%]" />
      <h1 className="mt-6 text-2xl font-semibold tracking-tight text-foreground">You&apos;re offline</h1>
      <p className="mt-2 max-w-xs text-sm text-pretty text-muted-foreground">
        Home will reconnect when your server is reachable.
      </p>
      <Button asChild className="mt-6 h-11 px-5 active:scale-[0.97] md:h-9">
        {/* Full navigation on purpose: a hard reload re-runs the network-first
            service worker path instead of a client-side route fetch. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/">Try again</a>
      </Button>
    </main>
  );
}
