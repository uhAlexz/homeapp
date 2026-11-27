import { cn } from "@/lib/utils";
import { WALLPAPER_GRAIN_STYLE, parseWallpaper, wallpaperStyle } from "@/lib/wallpapers";

interface WallpaperProps {
  /** Raw instance_settings.login_background value ("preset:<id>" or "file:<name>"). */
  value: string | null | undefined;
  /** Defaults to a fixed full-bleed layer behind the page (`fixed inset-0 -z-10`). */
  className?: string;
}

/**
 * Full-bleed generated wallpaper (Home + login). Server-safe: no hooks, no client JS.
 * Uploads render as a cover image under a subtle dark scrim so white text stays readable.
 */
export function Wallpaper({ value, className }: WallpaperProps) {
  const wp = parseWallpaper(value);
  return (
    <div
      aria-hidden="true"
      data-wallpaper={wp.type === "preset" ? wp.preset : "upload"}
      className={cn("pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-black", className)}
    >
      {wp.type === "upload" ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={wp.url} alt="" className="absolute inset-0 size-full object-cover" />
          <div className="absolute inset-0 bg-black/40" />
        </>
      ) : (
        <div className="absolute inset-0" style={wallpaperStyle(wp.preset)} />
      )}
      <div className="absolute inset-0" style={WALLPAPER_GRAIN_STYLE} />
    </div>
  );
}
