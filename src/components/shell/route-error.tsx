"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Restart, Warning } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Body of the route-group error boundaries ((app)/error.tsx, (desktop)/error.tsx).
 * Renders inside the shell so navigation keeps working; Dokploy-style empty state.
 * - `app`: management pages (card on black).
 * - `home`: the Home desktop (glass over the wallpaper).
 */
export function RouteError({
  error,
  reset,
  variant = "app",
}: {
  error: Error & { digest?: string };
  reset: () => void;
  variant?: "app" | "home";
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const home = variant === "home";

  return (
    <div
      className={cn(
        "flex w-full flex-1 items-center justify-center px-4 py-10 md:py-16",
        home && "pt-[calc(env(safe-area-inset-top)+4rem)]",
      )}
    >
      <section
        role="alert"
        aria-labelledby="route-error-title"
        data-testid="route-error"
        className={cn(
          "flex w-full max-w-md flex-col items-center px-6 py-10 text-center",
          home
            ? "glass rounded-3xl text-white"
            : "rounded-xl border border-dashed border-border bg-card text-foreground",
        )}
      >
        <span
          className={cn(
            "flex size-12 items-center justify-center rounded-xl border",
            home ? "border-white/15 bg-white/5" : "border-border bg-muted",
          )}
        >
          <Warning aria-hidden="true" className="size-6 text-status-error" />
        </span>
        <h1 id="route-error-title" className="mt-4 text-base font-semibold tracking-tight">
          Something went wrong
        </h1>
        <p className={cn("mt-1.5 text-sm text-pretty", home ? "text-white/65" : "text-muted-foreground")}>
          This page hit an unexpected error. Try again, or go back to Home if it keeps happening.
        </p>
        {error.digest ? (
          <p
            className={cn(
              "mt-3 font-mono text-xs break-all",
              home ? "text-white/45" : "text-muted-foreground/80",
            )}
          >
            Error ID: {error.digest}
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <Button
            className="h-11 px-4 active:scale-[0.97] md:h-9"
            onClick={() => reset()}
            data-testid="route-error-retry"
          >
            <Restart aria-hidden="true" className="size-4" />
            Try again
          </Button>
          {home ? (
            <Button
              variant="outline"
              className="h-11 px-4 active:scale-[0.97] md:h-9"
              onClick={() => window.location.reload()}
            >
              Reload
            </Button>
          ) : (
            <Button variant="outline" asChild className="h-11 px-4 active:scale-[0.97] md:h-9">
              <Link href="/">Go to Home</Link>
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}
