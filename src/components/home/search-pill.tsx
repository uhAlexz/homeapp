"use client";

import { useSyncExternalStore } from "react";
import { useCommandMenu } from "@/components/command-menu";
import { Search } from "@/components/icons";
import { cn } from "@/lib/utils";

const noopSubscribe = () => () => {};

function isApplePlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent;
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Small glass "Search ⌘K" pill under the app grid (Umbrel); opens the command menu. */
export function SearchPill({ className }: { className?: string }) {
  const commandMenu = useCommandMenu();
  // Server (and first client render) assume ⌘; non-Apple clients switch to "Ctrl K" after hydration.
  const apple = useSyncExternalStore(noopSubscribe, isApplePlatform, () => true);
  const shortcut = apple ? "⌘K" : "Ctrl K";

  return (
    <button
      type="button"
      data-testid="home-search"
      onClick={() => commandMenu.open()}
      aria-keyshortcuts={apple ? "Meta+K" : "Control+K"}
      className={cn(
        "glass inline-flex min-h-11 items-center gap-2 rounded-full pl-3.5 pr-2 text-xs font-medium text-white/80 md:min-h-9",
        "transition-[color,background-color,scale] duration-150 ease-standard hover:bg-white/10 hover:text-white active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60",
        className,
      )}
    >
      <Search size={14} aria-hidden />
      Search
      <kbd className="rounded-full bg-white/10 px-2 py-0.5 font-sans text-[11px] font-medium text-white/60">
        {shortcut}
      </kbd>
    </button>
  );
}
