import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Umbrel-style frame for the public screens (login, onboarding): a centred column over the
 * full-bleed wallpaper (render <Wallpaper /> as a child; it is `fixed -z-10`), with
 * generous space and safe-area padding.
 */
export function AuthScreen({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <main
      className={cn(
        "relative isolate flex min-h-dvh flex-1 flex-col items-center justify-center px-5",
        "pt-[max(3rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))]",
        className,
      )}
    >
      {children}
    </main>
  );
}

/** Frosted glass panel used on the auth screens. */
export const AUTH_GLASS = "glass-strong rounded-3xl";

/** Inputs on glass: darker fill and a light hairline so they read over any wallpaper. */
export const AUTH_INPUT =
  "h-11 rounded-xl border-white/15 bg-black/30 px-3.5 text-[15px] placeholder:text-white/40 dark:bg-black/30 focus-visible:border-white/40 focus-visible:ring-white/15 md:text-sm";

/** Labels on glass. */
export const AUTH_LABEL = "text-[13px] font-medium text-white/80";
