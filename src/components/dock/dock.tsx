"use client";

import { useRef, useSyncExternalStore, type ReactNode } from "react";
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

/** Base tile size on desktop (px); mobile uses 48px via CSS. */
const BASE = 50;
/** Tile size right under the pointer. */
const MAX = 72;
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

/** The squircle tile; grows with pointer proximity when magnification is on. */
function DockTile({
  mouseX,
  magnify,
  children,
}: {
  mouseX: MotionValue<number>;
  magnify: boolean;
  children: ReactNode;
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
        "flex size-12 items-center justify-center rounded-2xl bg-white/10 text-white md:size-[50px]",
        "shadow-[inset_0_1px_0_0_rgb(255_255_255/0.12)] transition-[background-color,scale] duration-150 ease-(--ease-standard)",
        "group-hover/dock-item:bg-white/15 group-active/dock-item:scale-[0.97]",
        "group-focus-visible/dock-item:ring-2 group-focus-visible/dock-item:ring-white/70",
      )}
    >
      {children}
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
  "group/dock-item relative flex shrink-0 flex-col items-center rounded-2xl outline-none select-none [-webkit-tap-highlight-color:transparent]";

/**
 * Umbrel-style glass dock, fixed bottom-centre.
 * - `home`: visible at every breakpoint, adds a Search item that opens the command menu.
 * - `app`: mobile-only primary nav for management pages (`md:hidden`).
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

  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3",
        "pb-[max(var(--dock-offset),env(safe-area-inset-bottom))]",
        variant === "app" && "md:hidden",
        className,
      )}
    >
      <nav
        aria-label="Main"
        data-testid="dock"
        onMouseMove={magnify ? (event) => mouseX.set(event.clientX) : undefined}
        onMouseLeave={magnify ? () => mouseX.set(Number.POSITIVE_INFINITY) : undefined}
        className="glass-strong pointer-events-auto flex h-(--dock-height) items-end gap-3 rounded-3xl px-3 pb-3"
      >
        {DOCK_LINKS.map((item) => {
          const active = dockIsActive(item.href, pathname);
          const Icon = item.icon;
          return (
            <DockTooltip key={item.slug} label={item.title} enabled={hover}>
              <Link
                href={item.href}
                aria-label={item.title}
                aria-current={active ? "page" : undefined}
                data-testid={`dock-${item.slug}`}
                className={itemClass}
              >
                <DockTile mouseX={mouseX} magnify={magnify}>
                  <Icon size="50%" weight="Filled" aria-hidden="true" />
                </DockTile>
                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-2 left-1/2 size-1 -translate-x-1/2 rounded-full bg-white"
                  />
                ) : null}
              </Link>
            </DockTooltip>
          );
        })}

        {showSearch ? (
          <>
            <span aria-hidden="true" className="mb-1 h-10 w-px shrink-0 bg-white/15 md:mb-[5px]" />
            <DockTooltip label="Search" enabled={hover}>
              <button
                type="button"
                aria-label="Search"
                aria-haspopup="dialog"
                data-testid="dock-search"
                onClick={commandMenu.open}
                className={itemClass}
              >
                <DockTile mouseX={mouseX} magnify={magnify}>
                  <Search size="50%" weight="Filled" aria-hidden="true" />
                </DockTile>
              </button>
            </DockTooltip>
          </>
        ) : null}
      </nav>
    </div>
  );
}
