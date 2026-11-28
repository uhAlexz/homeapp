"use client";

import { RouteError } from "@/components/shell/route-error";

/** Error boundary for the Home desktop: keeps the wallpaper, account button and dock. */
export default function DesktopError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main id="main-content" tabIndex={-1} className="flex w-full flex-1 flex-col outline-none">
      <RouteError error={error} reset={reset} variant="home" />
    </main>
  );
}
