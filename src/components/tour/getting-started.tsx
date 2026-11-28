"use client";

import { useState } from "react";
import Link from "next/link";
import { Apps, Check, ChevronRight, Clock, Close, Debloat, Plug, Start, type IconComponent } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { GettingStartedStatus } from "./getting-started-data";
import { Spotlight, type SpotlightStep } from "./spotlight";
import { useGettingStarted } from "./store";

/** Spotlight steps for Home. Targets: data-tour attributes in (desktop)/page.tsx, existing landmarks/testids. */
export const HOME_TOUR: SpotlightStep[] = [
  {
    target: '[data-tour="greeting"]',
    title: "This is your Home",
    body: "Your desktop for everything running on this server. Change the title, logo and wallpaper in Settings.",
    radius: 24,
  },
  {
    target: 'section[aria-label="Overview"]',
    title: "Widgets at a glance",
    body: "Running containers, memory use and the space you could reclaim, updated live.",
    radius: 24,
  },
  {
    target: 'section[aria-label="Apps"]',
    title: "Your apps",
    body: "Each project is an icon. Open one for its stacks, logs and settings; right-click to start, stop or restart it.",
    radius: 24,
  },
  {
    target: '[data-testid="home-search"]',
    title: "Search everything",
    body: "Press Ctrl K (⌘K on a Mac) anywhere to jump to an app, a page or an action.",
    radius: 999,
  },
  {
    target: '[data-testid="dock"]',
    title: "The dock",
    body: "Projects, Templates, Debloat and Settings are always one tap away, on every page.",
    padding: 6,
    radius: 32,
  },
];

interface Item {
  id: string;
  title: string;
  description: string;
  href: string;
  done: boolean;
  icon: IconComponent;
}

/**
 * Home "Get started" card: a short checklist computed from real data (deployed stacks,
 * integrations, schedules, cleanups) plus "Take the tour". Dismissible; remembered in
 * localStorage; hidden once everything is done. Renders nothing until hydrated.
 */
export function GettingStarted({ status }: { status: GettingStartedStatus | null }) {
  const [state, update] = useGettingStarted();
  const [touring, setTouring] = useState(false);

  const spotlight = (
    <Spotlight
      steps={HOME_TOUR}
      open={touring}
      onClose={() => {
        setTouring(false);
        update((s) => ({ ...s, tourDone: true }));
      }}
    />
  );

  if (!status || !state) return spotlight;

  const items: Item[] = [
    {
      id: "deploy",
      title: "Deploy your first app",
      description: "Pick one from Templates and Home sets it up.",
      href: "/templates",
      done: status.deployed,
      icon: Apps,
    },
    {
      id: "connect",
      title: "Connect a service",
      description: "GitHub, Cloudflare or Tailscale, in about a minute.",
      href: "/settings/integrations",
      done: status.connected,
      icon: Plug,
    },
    {
      id: "schedule",
      title: "Set up a schedule",
      description: "Back up, restart or update an app automatically.",
      href: status.firstProjectSlug ? `/projects/${encodeURIComponent(status.firstProjectSlug)}/schedules` : "/projects",
      done: status.scheduled,
      icon: Clock,
    },
    {
      id: "cleanup",
      title: "Try a cleanup",
      description: "See how much space unused images and volumes take.",
      href: "/debloat",
      done: status.cleaned,
      icon: Debloat,
    },
  ].map((i) => ({ ...i, done: i.done || state.manual[i.id] === true }));

  const doneCount = items.filter((i) => i.done).length;
  const allDone = doneCount === items.length;
  if (state.dismissed || allDone) return spotlight;

  return (
    <>
      <section
        aria-labelledby="getting-started-title"
        data-testid="home-getting-started"
        className="glass mx-auto mt-8 w-full max-w-xl rounded-3xl p-4 text-left text-white sm:p-5 md:mt-9 short:mt-6"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="getting-started-title" className="text-base font-semibold tracking-tight">
              Get started
            </h2>
            <p className="mt-0.5 text-sm text-white/65 tabular-nums">
              {doneCount} of {items.length} done
            </p>
          </div>
          <button
            type="button"
            onClick={() => setTouring(true)}
            data-testid="home-take-tour"
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 text-sm font-medium text-black transition-[background-color,scale] duration-150 ease-standard outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black active:scale-[0.97] md:min-h-9"
          >
            <Start aria-hidden className="size-4" />
            {state.tourDone ? "Tour again" : "Take the tour"}
          </button>
          <button
            type="button"
            aria-label="Hide Get started"
            data-testid="home-getting-started-dismiss"
            onClick={() => update((s) => ({ ...s, dismissed: true }))}
            className="-mt-1 -mr-1 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors duration-150 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 md:size-9"
          >
            <Close aria-hidden className="size-4" />
          </button>
        </div>

        <div
          role="progressbar"
          aria-label="Get started progress"
          aria-valuemin={0}
          aria-valuemax={items.length}
          aria-valuenow={doneCount}
          className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/10"
        >
          <span
            className="block h-full rounded-full bg-white transition-[width] duration-300 ease-standard motion-reduce:transition-none"
            style={{ width: `${(doneCount / items.length) * 100}%` }}
          />
        </div>

        <ul className="mt-3 divide-y divide-white/10">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.id}>
                <Link
                  href={item.href}
                  data-testid={`getting-started-${item.id}`}
                  data-done={item.done ? "true" : "false"}
                  className="group/item -mx-2 flex min-h-14 items-center gap-3 rounded-xl px-2 py-2 outline-none transition-colors duration-150 hover:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <span
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-full",
                      item.done ? "bg-status-running/20 text-status-running" : "bg-white/10 text-white/80",
                    )}
                  >
                    {item.done ? <Check aria-hidden className="size-4" /> : <Icon aria-hidden className="size-4" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-sm font-medium", item.done && "text-white/60")}>
                      {item.title}
                      {item.done ? <span className="sr-only"> (done)</span> : null}
                    </span>
                    <span className="block truncate text-xs text-white/55">{item.description}</span>
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-white/40 transition-colors duration-150 group-hover/item:text-white/80"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
      {spotlight}
    </>
  );
}
