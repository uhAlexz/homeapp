"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { PROJECT_TABS } from "./project-context";
import { projectHref } from "./shared";

const FADE = "24px";

/**
 * Horizontal tab bar of the project page. Each tab is a link to its sub-route; the active one
 * gets a white underline and aria-current="page". Scrolls sideways on narrow screens with fade
 * edges that only appear on the side that has more tabs.
 */
export function ProjectTabsNav({
  slug,
  activeId,
  className,
}: {
  slug: string;
  activeId: string;
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(el);
    void Promise.resolve().then(measure);
    return () => observer.disconnect();
  }, [measure]);

  // Keep the active tab visible when it changes (deep links to the last tabs on a phone).
  useEffect(() => {
    const el = scrollRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  const mask =
    edges.left || edges.right
      ? `linear-gradient(to right, ${edges.left ? "transparent" : "black"}, black ${FADE}, black calc(100% - ${FADE}), ${edges.right ? "transparent" : "black"})`
      : undefined;

  return (
    <nav aria-label="Project sections" className={cn("-mx-4 md:-mx-6", className)}>
      <div
        ref={scrollRef}
        onScroll={measure}
        className="flex overflow-x-auto px-2.5 [scrollbar-width:none] md:px-4.5 [&::-webkit-scrollbar]:hidden"
        style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
      >
        {PROJECT_TABS.map((tab) => {
          const active = tab.id === activeId;
          return (
            <Link
              key={tab.id}
              href={projectHref(slug, tab.href)}
              aria-current={active ? "page" : undefined}
              data-testid={`project-tab-${tab.id}`}
              className={cn(
                "group relative flex shrink-0 items-center px-1.5 py-2.5 text-sm whitespace-nowrap outline-none max-md:min-h-11",
                "text-muted-foreground transition-colors duration-150 ease-standard hover:text-foreground motion-reduce:transition-none",
                "after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-transparent",
                "aria-[current=page]:text-foreground aria-[current=page]:after:bg-foreground",
              )}
            >
              <span className="rounded-md px-1.5 py-0.5 group-hover:bg-muted/60 group-focus-visible:ring-2 group-focus-visible:ring-ring/60">
                {tab.title}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
