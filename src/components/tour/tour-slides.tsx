"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Debloat, Search } from "@/components/icons";
import { WallpaperPreview } from "@/components/settings/wallpaper-swatch";
import { appIconUrl } from "@/lib/app-icons";
import { cn } from "@/lib/utils";

/**
 * Onboarding "Quick tour": 3–4 slides with small illustrations built from the real UI
 * vocabulary (glass widgets, squircle app icons, status dots, the dock). Dots + Back/Next,
 * arrow keys switch slides. Fades are disabled under prefers-reduced-motion.
 */

const APPS = ["jellyfin", "immich", "home-assistant", "nextcloud", "vaultwarden", "pihole", "grafana", "n8n"] as const;

function AppSquircle({ slug, className, dim }: { slug: string; className?: string; dim?: boolean }) {
  return (
    <span
      className={cn(
        "flex aspect-square items-center justify-center rounded-[22%] bg-white/[0.08] ring-1 ring-white/10 ring-inset",
        dim && "opacity-45",
        className,
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={appIconUrl(slug)} alt="" className="size-[62%] object-contain" draggable={false} />
    </span>
  );
}

function Frame({ wallpaper, children, className }: { wallpaper: string; children: ReactNode; className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative aspect-[16/10] w-full overflow-hidden rounded-2xl border border-white/10 bg-black shadow-[0_16px_48px_-16px_rgb(0_0_0/0.8)]",
        className,
      )}
    >
      <WallpaperPreview preset={wallpaper} />
      <div className="absolute inset-0">{children}</div>
    </div>
  );
}

function HomeArt({ wallpaper }: { wallpaper: string }) {
  return (
    <Frame wallpaper={wallpaper}>
      <div className="flex h-full flex-col items-center px-[8%] pt-[6%]">
        <span className="h-[7%] w-[22%] rounded-full bg-white/80" />
        <div className="mt-[5%] grid w-full grid-cols-3 gap-[3%]">
          {[0, 1, 2].map((i) => (
            <span key={i} className="glass block aspect-[2.2/1] rounded-[10px]" />
          ))}
        </div>
        <div className="mt-[6%] grid w-[78%] grid-cols-6 gap-[4%]">
          {APPS.slice(0, 6).map((s) => (
            <AppSquircle key={s} slug={s} />
          ))}
        </div>
        <span className="glass mt-[5%] h-[7%] w-[18%] rounded-full" />
        <span className="glass absolute bottom-[5%] left-1/2 flex h-[11%] w-[34%] -translate-x-1/2 items-center justify-center gap-[6%] rounded-[12px] px-[3%]">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={cn("aspect-square h-[62%] rounded-[28%]", i === 0 ? "bg-white" : "bg-white/15")} />
          ))}
        </span>
      </div>
    </Frame>
  );
}

function ProjectsArt({ wallpaper }: { wallpaper: string }) {
  const rows = [
    { slug: "immich", name: "Photos", meta: "2 stacks", status: "bg-status-running" },
    { slug: "jellyfin", name: "Media", meta: "1 stack", status: "bg-status-running" },
    { slug: "home-assistant", name: "Smart home", meta: "1 stack", status: "bg-status-warning" },
    { slug: "grafana", name: "Monitoring", meta: "3 stacks", status: "bg-status-stopped" },
  ];
  return (
    <Frame wallpaper={wallpaper}>
      <div className="absolute inset-[6%] flex overflow-hidden rounded-[12px] border border-white/10 bg-black/80">
        <div className="hidden w-[24%] flex-col gap-[6%] border-r border-white/10 p-[3%] sm:flex">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={cn("h-[7%] rounded-full", i === 1 ? "bg-white/50" : "bg-white/15")} />
          ))}
        </div>
        <div className="grid flex-1 grid-cols-2 content-start gap-[4%] p-[4%]">
          {rows.map((r) => (
            <div key={r.name} className="relative flex items-center gap-2 rounded-[8px] border border-white/10 bg-white/[0.03] p-[6%]">
              <span className={cn("absolute -top-0.5 -right-0.5 size-1.5 rounded-full ring-2 ring-black", r.status)} />
              <AppSquircle slug={r.slug} className="w-[30%] shrink-0" />
              <span className="min-w-0">
                <span className="block truncate text-[9px] font-medium text-white sm:text-[10px]">{r.name}</span>
                <span className="block truncate text-[8px] text-white/50 sm:text-[9px]">{r.meta}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </Frame>
  );
}

function TemplatesArt({ wallpaper }: { wallpaper: string }) {
  return (
    <Frame wallpaper={wallpaper}>
      <div className="absolute inset-[6%] flex flex-col overflow-hidden rounded-[12px] border border-white/10 bg-black/80 p-[4%]">
        <span className="flex h-[12%] w-[55%] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-[3%] text-white/50">
          <Search aria-hidden className="size-2.5" />
          <span className="h-[30%] w-[40%] rounded-full bg-white/20" />
        </span>
        <div className="mt-[4%] grid flex-1 grid-cols-4 content-start gap-[4%]">
          {APPS.map((s, i) => (
            <div key={s} className="flex flex-col items-center gap-1 rounded-[8px] border border-white/10 bg-white/[0.03] p-[10%]">
              <AppSquircle slug={s} className="w-[55%]" />
              <span className={cn("h-1 w-[70%] rounded-full", i === 1 ? "bg-white" : "bg-white/20")} />
            </div>
          ))}
        </div>
      </div>
    </Frame>
  );
}

function DebloatArt({ wallpaper }: { wallpaper: string }) {
  const shares = [
    { label: "Unused images", w: "48%", o: "bg-white" },
    { label: "Build cache", w: "24%", o: "bg-white/60" },
    { label: "Exited containers", w: "16%", o: "bg-white/35" },
    { label: "Orphaned volumes", w: "12%", o: "bg-white/20" },
  ];
  return (
    <Frame wallpaper={wallpaper}>
      <div className="absolute inset-[8%] flex flex-col justify-center gap-[6%] rounded-[12px] border border-white/10 bg-black/80 p-[6%]">
        <div className="flex items-center gap-2 text-white">
          <Debloat aria-hidden className="size-4" />
          <span className="text-lg font-semibold tabular-nums sm:text-2xl">3.4 GB</span>
          <span className="text-[10px] text-white/55 sm:text-xs">can be reclaimed</span>
        </div>
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/10">
          {shares.map((s) => (
            <span key={s.label} className={cn("h-full", s.o)} style={{ width: s.w }} />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1">
          {shares.map((s) => (
            <span key={s.label} className="flex items-center gap-1.5 text-[9px] text-white/65 sm:text-[11px]">
              <span className={cn("size-1.5 shrink-0 rounded-full", s.o)} />
              {s.label}
            </span>
          ))}
        </div>
        <span className="self-start rounded-md bg-white px-2 py-1 text-[9px] font-medium text-black sm:text-[11px]">Clean up 3.4 GB</span>
      </div>
    </Frame>
  );
}

export interface TourSlide {
  id: string;
  title: string;
  body: string;
  art: (wallpaper: string) => ReactNode;
}

export const TOUR_SLIDES: TourSlide[] = [
  {
    id: "home",
    title: "Your Home",
    body: "Every app gets an icon on Home. Right-click one to start, stop or read its logs. The dock at the bottom takes you everywhere else.",
    art: (w) => <HomeArt wallpaper={w} />,
  },
  {
    id: "projects",
    title: "Projects and stacks",
    body: "A project groups the containers that belong together. Each compose file in it is a stack you can start, redeploy or roll back.",
    art: (w) => <ProjectsArt wallpaper={w} />,
  },
  {
    id: "templates",
    title: "Templates",
    body: "Pick an app from the catalog. Home fills in passwords and ports, then deploys it while you watch the log.",
    art: (w) => <TemplatesArt wallpaper={w} />,
  },
  {
    id: "debloat",
    title: "Debloat",
    body: "Old images, stopped containers and orphaned volumes add up. Debloat shows exactly what's safe to remove before anything is deleted.",
    art: (w) => <DebloatArt wallpaper={w} />,
  },
];

export function TourSlides({ wallpaper, className }: { wallpaper: string; className?: string }) {
  const [index, setIndex] = useState(0);
  const id = useId();
  const slide = TOUR_SLIDES[index];
  const last = TOUR_SLIDES.length - 1;

  function go(next: number) {
    setIndex(Math.max(0, Math.min(last, next)));
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      go(index + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(index - 1);
    }
  }

  return (
    <div
      role="group"
      aria-roledescription="carousel"
      aria-label="Quick tour"
      onKeyDown={onKeyDown}
      className={cn("space-y-4", className)}
    >
      <div
        role="group"
        aria-roledescription="slide"
        aria-label={`${index + 1} of ${TOUR_SLIDES.length}: ${slide.title}`}
        id={`${id}-slide`}
      >
        {/* Re-keyed so each slide fades in; no motion when reduced motion is requested. */}
        <div key={slide.id} className="animate-in fade-in-0 duration-200 motion-reduce:animate-none">
          {slide.art(wallpaper)}
          <h2 className="mt-4 text-base font-semibold text-white">{slide.title}</h2>
          <p className="mt-1 min-h-[3lh] text-sm text-pretty text-white/70 sm:min-h-[2lh]">{slide.body}</p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => go(index - 1)}
          disabled={index === 0}
          aria-controls={`${id}-slide`}
          className="inline-flex size-11 items-center justify-center rounded-full text-white/80 transition-colors duration-150 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-3 focus-visible:ring-white/30 disabled:opacity-30 md:size-9"
          aria-label="Previous slide"
        >
          <ChevronLeft aria-hidden className="size-4" />
        </button>
        <div className="flex items-center gap-1">
          {TOUR_SLIDES.map((s, i) => (
            <button
              key={s.id}
              type="button"
              onClick={() => go(i)}
              aria-label={`Slide ${i + 1}: ${s.title}`}
              aria-current={i === index ? "step" : undefined}
              aria-controls={`${id}-slide`}
              className="group/dot flex size-8 items-center justify-center rounded-full outline-none focus-visible:ring-3 focus-visible:ring-white/30"
            >
              <span
                className={cn(
                  "block h-1.5 rounded-full transition-[width,background-color] duration-200 ease-standard motion-reduce:transition-none",
                  i === index ? "w-5 bg-white" : "w-1.5 bg-white/30 group-hover/dot:bg-white/60",
                )}
              />
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => go(index + 1)}
          disabled={index === last}
          aria-controls={`${id}-slide`}
          data-testid="onboarding-tour-next"
          className="inline-flex size-11 items-center justify-center rounded-full text-white/80 transition-colors duration-150 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-3 focus-visible:ring-white/30 disabled:opacity-30 md:size-9"
          aria-label="Next slide"
        >
          <ChevronRight aria-hidden className="size-4" />
        </button>
      </div>
      <p className="sr-only" aria-live="polite">
        Slide {index + 1} of {TOUR_SLIDES.length}: {slide.title}
      </p>
    </div>
  );
}
