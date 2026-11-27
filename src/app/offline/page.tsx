import { StatusWindow } from "@/components/status-window";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Offline" };

export default function OfflinePage() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <StatusWindow status="stopped" size="lg" />
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-semibold text-foreground">
          You’re offline
        </h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          Home needs a connection to reach your servers. Check your network and try
          again.
        </p>
      </div>
      <Button variant="outline" asChild>
        {/* Full navigation on purpose: a hard reload re-runs the network-first
            service worker path instead of a client-side route fetch. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/">Try again</a>
      </Button>
    </div>
  );
}
