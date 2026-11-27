"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { greetingFor } from "./data";

/** Re-check the hour once a minute so a tab left open rolls over to the next greeting. */
function subscribe(onChange: () => void): () => void {
  const t = window.setInterval(onChange, 60_000);
  return () => window.clearInterval(t);
}

function clientHour(): number {
  return new Date().getHours();
}

/**
 * "Good morning, alex." in the visitor's local time. The server renders with its own hour
 * (`serverHour`); after hydration useSyncExternalStore switches to the client hour without a
 * hydration mismatch.
 */
export function HomeGreeting({
  username,
  serverHour,
  className,
}: {
  username: string;
  serverHour: number;
  className?: string;
}) {
  const hour = useSyncExternalStore(subscribe, clientHour, () => serverHour);
  return (
    <p
      data-testid="home-greeting"
      className={cn(
        "text-balance text-4xl font-semibold tracking-tight text-white md:text-5xl",
        "[text-shadow:0_2px_24px_rgb(0_0_0/0.45),0_1px_2px_rgb(0_0_0/0.35)]",
        className,
      )}
    >
      {`${greetingFor(hour)}, ${username}.`}
    </p>
  );
}
