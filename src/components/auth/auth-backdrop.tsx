import type { CSSProperties } from "react";
import { Wallpaper } from "@/components/wallpaper";
import { wallpaperStyle } from "@/lib/wallpapers";

/** Preset preview style (used by the v1 settings form swatches). Accepts current and legacy ids. */
export function presetBackgroundStyle(name: string): CSSProperties {
  return wallpaperStyle(name);
}

interface AuthBackdropProps {
  /** Raw instance_settings.login_background value, e.g. "preset:graphite" or "file:abc.png". */
  loginBackground: string;
}

/** @deprecated Render `<Wallpaper value={...} />` directly. */
export function AuthBackdrop({ loginBackground }: AuthBackdropProps) {
  return <Wallpaper value={loginBackground} />;
}
