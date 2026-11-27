"use client";

import { useCommandMenu } from "@/components/command-menu";
import { Search } from "@/components/icons";
import { useModKey } from "@/components/shell/use-mod-key";
import { cn } from "@/lib/utils";

/** Small glass "Search ⌘K" pill under the app grid (Umbrel); opens the command menu. */
export function SearchPill({ className }: { className?: string }) {
  const commandMenu = useCommandMenu();
  const shortcut = useModKey();

  return (
    <button
      type="button"
      data-testid="home-search"
      onClick={() => commandMenu.open()}
      aria-keyshortcuts={shortcut.ariaKeyShortcuts}
      className={cn(
        "glass inline-flex min-h-11 items-center gap-2 rounded-full pl-3.5 pr-2 pointer-coarse:pr-4 text-xs font-medium text-white/80 md:min-h-9",
        "transition-[color,background-color,scale] duration-150 ease-standard hover:bg-white/10 hover:text-white active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60",
        className,
      )}
    >
      <Search size={14} aria-hidden />
      Search
      {/* Keyboard hint only for fine pointers (CSS, so it's hydration-safe). */}
      <kbd className="rounded-full bg-white/10 px-2 py-0.5 font-sans text-[11px] font-medium text-white/60 pointer-coarse:hidden">
        {shortcut.label}
      </kbd>
    </button>
  );
}
