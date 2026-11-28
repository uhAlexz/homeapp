"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import { cn } from "@/lib/utils";
import { isActive } from "@/lib/nav";
import { Debloat, Home, Projects, Search, Settings, type IconComponent } from "@/components/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCommandMenu } from "@/components/command-menu";

interface DockLink {
  slug: string;
  title: string;
  href: string;
  icon: IconComponent;
}

const DOCK_LINKS: readonly DockLink[] = [
  { slug: "home", title: "Home", href: "/", icon: Home },
  { slug: "projects", title: "Projects", href: "/projects", icon: Projects },
  { slug: "debloat", title: "Debloat", href: "/debloat", icon: Debloat },
  { slug: "settings", title: "Settings", href: "/settings", icon: Settings },
];

/** Base tile size on desktop (px); mobile uses 50px via CSS. Keep --dock-height (globals.css) in sync. */
const BASE = 54;
/** Tile size right under the pointer. */
const MAX = 76;
/** Pointer distance (px) over which neighbours are magnified. */
const RANGE = 140;
const FAR = 10_000;

// Magnification only for a fine, hovering pointer on desktop widths.
const MAGNIFY_QUERY = "(hover: hover) and (pointer: fine) and (min-width: 768px)";

function subscribeMagnify(onChange: () => void) {
  const mql = window.matchMedia(MAGNIFY_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/** `hover`: desktop pointer (tooltips). `magnify`: hover and motion allowed. */
function useDockPointer(): { hover: boolean; magnify: boolean } {
  const reduced = useReducedMotion();
  const hover = useSyncExternalStore(
    subscribeMagnify,
    () => window.matchMedia(MAGNIFY_QUERY).matches,
    () => false,
  );
  return { hover, magnify: hover && !reduced };
}

function dockIsActive(href: string, pathname: string): boolean {
  // The dock's Settings entry covers every settings sub-page.
  if (href === "/settings") return pathname === "/settings" || pathname.startsWith("/settings/");
  return isActive(href, pathname);
}

/**
 * The squircle tile; grows with pointer proximity when magnification is on.
 * Inactive: translucent tile with an Outline glyph. Active: solid white tile with a black Filled glyph.
 */
function DockTile({
  mouseX,
  magnify,
  active = false,
  icon: Icon,
}: {
  mouseX: MotionValue<number>;
  magnify: boolean;
  active?: boolean;
  icon: IconComponent;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const distance = useTransform(mouseX, (x: number) => {
    const el = ref.current;
    if (!el || !Number.isFinite(x)) return FAR;
    const rect = el.getBoundingClientRect();
    return x - (rect.left + rect.width / 2);
  });
  const target = useTransform(distance, [-RANGE, 0, RANGE], [BASE, MAX, BASE]);
  const size = useSpring(target, { mass: 0.1, stiffness: 170, damping: 14 });

  return (
    <motion.span
      ref={ref}
      style={magnify ? { width: size, height: size } : undefined}
      className={cn(
        "flex size-[50px] items-center justify-center rounded-[18px] md:size-[54px] md:rounded-[19px]",
        "transition-[background-color,color,scale] duration-150 ease-(--ease-standard) group-active/dock-item:scale-[0.97]",
        "outline-offset-2 group-focus-visible/dock-item:outline-2 group-focus-visible/dock-item:outline-white/80",
        active
          ? "bg-white text-black group-hover/dock-item:bg-white/90"
          : "bg-white/[0.08] text-white ring-1 ring-white/10 ring-inset group-hover/dock-item:bg-white/15",
      )}
    >
      <Icon
        size={24}
        weight={active ? "Filled" : "Outline"}
        aria-hidden="true"
        className="size-[22px] shrink-0 md:size-6"
      />
    </motion.span>
  );
}

function DockTooltip({ label, enabled, children }: { label: string; enabled: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={10} hidden={!enabled}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

const itemClass =
  "group/dock-item relative flex shrink-0 flex-col items-center rounded-[18px] outline-none select-none [-webkit-tap-highlight-color:transparent]";

/**
 * Umbrel-style glass dock, fixed bottom-centre.
 * - `home`: visible at every breakpoint, adds a Search item that opens the command menu.
 * - `app`: mobile-only primary nav for management pages (`md:hidden`); slides away while
 *   scrolling down and comes back on the way up.
 */
export function Dock({
  variant = "home",
  className,
}: {
  variant?: "home" | "app";
  className?: string;
}) {
  const pathname = usePathname();
  const commandMenu = useCommandMenu();
  const { hover, magnify } = useDockPointer();
  const mouseX = useMotionValue<number>(Number.POSITIVE_INFINITY);
  const showSearch = variant === "home";
  // app variant only: hide while the user scrolls down the page (window scrolls on <md).
  const [scrollHidden, setScrollHidden] = useState(false);

  useEffect(() => {
    if (variant !== "app") return;
    // Hide after ~8px of downward scroll; show again after ~8px back up (deadband vs jitter).
    let lastY = window.scrollY;
    let hiddenNow = false;
    const onScroll = () => {
      const y = window.scrollY;
      if (y <= 96) {
        if (hiddenNow) {
          hiddenNow = false;
          setScrollHidden(false);
        }
        lastY = y;
        return;
      }
      if (!hiddenNow && y - lastY > 8) {
        hiddenNow = true;
        setScrollHidden(true);
      } else if (hiddenNow && y - lastY < -8) {
        hiddenNow = false;
        setScrollHidden(false);
      } else {
        return;
      }
      lastY = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [variant]);

  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3",
        "pb-[max(var(--dock-offset),env(safe-area-inset-bottom))]",
        variant === "app" &&
          "transition-transform duration-200 ease-standard motion-reduce:transition-none md:hidden",
        variant === "app" && scrollHidden && "translate-y-[calc(100%+1rem)]",
        className,
      )}
    >
      <nav
        aria-label="Dock"
        data-testid="dock"
        onMouseMove={magnify ? (event) => mouseX.set(event.clientX) : undefined}
        onMouseLeave={magnify ? () => mouseX.set(Number.POSITIVE_INFINITY) : undefined}
        className="glass-strong pointer-events-auto flex h-(--dock-height) items-end gap-2.5 rounded-[28px] px-2.5 pb-2.5 md:px-3 md:pb-3"
      >
        {DOCK_LINKS.map((item) => {
          const active = dockIsActive(item.href, pathname);
          return (
            <DockTooltip key={item.slug} label={item.title} enabled={hover}>
              <Link
                href={item.href}
                aria-label={item.title}
                aria-current={active ? "page" : undefined}
                data-testid={`dock-${item.slug}`}
                className={itemClass}
              >
                <DockTile mouseX={mouseX} magnify={magnify} active={active} icon={item.icon} />
              </Link>
            </DockTooltip>
          );
        })}

        {showSearch ? (
          <>
            <span aria-hidden="true" className="mb-[7px] h-9 w-px shrink-0 bg-white/15 md:mb-[9px]" />
            <DockTooltip label="Search" enabled={hover}>
              <button
                type="button"
                aria-label="Search"
                aria-haspopup="dialog"
                data-testid="dock-search"
                onClick={commandMenu.open}
                className={itemClass}
              >
                <DockTile mouseX={mouseX} magnify={magnify} icon={Search} />
              </button>
            </DockTooltip>
          </>
        ) : null}
      </nav>
    </div>
  );
}
