"use client";

import { RouteError } from "@/components/shell/route-error";

/** Error boundary for management pages: renders inside the shell, so the sidebar and dock still work. */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError error={error} reset={reset} variant="app" />;
}
