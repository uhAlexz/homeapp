"use client";

import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};

function isApplePlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent;
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/**
 * Command-menu shortcut label for the current platform: "⌘K" on Apple, "Ctrl K" elsewhere.
 * Server (and the first client render) assume ⌘; non-Apple clients switch after hydration.
 * Hide the hint on touch devices with CSS (`pointer-coarse:hidden`), not here, so it stays hydration-safe.
 */
export function useModKey(): { apple: boolean; label: string; ariaKeyShortcuts: string } {
  const apple = useSyncExternalStore(noopSubscribe, isApplePlatform, () => true);
  return {
    apple,
    label: apple ? "⌘K" : "Ctrl K",
    ariaKeyShortcuts: apple ? "Meta+K" : "Control+K",
  };
}
