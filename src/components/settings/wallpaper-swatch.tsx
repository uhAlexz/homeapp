import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { WALLPAPER_GRAIN_STYLE, getWallpaperPreset } from "@/lib/wallpapers";

/**
 * The real preset CSS, laid out at 10x the thumbnail and scaled down, so gradients
 * (some sized in vmin) read like the full-screen wallpaper instead of a zoomed-in crop.
 */
const SCALED: CSSProperties = {
  position: "absolute",
  left: 0,
  top: 0,
  width: "1000%",
  height: "1000%",
  transform: "scale(0.1)",
  transformOrigin: "0 0",
};

export function WallpaperPreview({ preset, className }: { preset: string; className?: string }) {
  const wp = getWallpaperPreset(preset);
  return (
    <span aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-hidden bg-black", className)}>
      <span style={{ ...SCALED, ...wp.css }} />
      <span style={{ ...SCALED, ...WALLPAPER_GRAIN_STYLE }} />
    </span>
  );
}

/** Selectable wallpaper thumbnail. Selected = white outline (reads on cards and on glass). */
export function WallpaperSwatch({
  label,
  selected,
  onSelect,
  children,
  showLabel = true,
  className,
  disabled,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  /** Thumbnail content, e.g. <WallpaperPreview /> or an <img>. */
  children: ReactNode;
  showLabel?: boolean;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Wallpaper ${label}`}
      onClick={onSelect}
      disabled={disabled}
      className={cn("group/wp flex min-w-0 flex-col gap-1.5 text-left outline-none disabled:opacity-50", className)}
    >
      <span
        className={cn(
          "relative block aspect-[16/10] w-full overflow-hidden rounded-lg border border-white/10 transition-[outline-color,border-color] duration-150",
          "outline-2 outline-offset-2",
          selected ? "outline-white" : "outline-transparent group-hover/wp:border-white/30",
          "group-focus-visible/wp:ring-3 group-focus-visible/wp:ring-ring/60",
        )}
      >
        {children}
      </span>
      {showLabel ? (
        <span
          className={cn(
            "truncate text-xs transition-colors duration-150",
            selected ? "text-foreground" : "text-muted-foreground group-hover/wp:text-foreground",
          )}
        >
          {label}
        </span>
      ) : null}
    </button>
  );
}
