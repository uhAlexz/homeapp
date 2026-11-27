/**
 * Generated monochrome wallpapers (design system v2). No image assets: every preset
 * is layered CSS gradients (soft white light over black) plus a shared SVG grain.
 *
 * Stored in instance_settings.login_background as:
 *   "preset:<id>"   — one of WALLPAPER_IDS (legacy v1 ids are mapped, see LEGACY_WALLPAPER_IDS)
 *   "file:<name>"   — an uploaded image, served by GET /api/branding/login-background
 *
 * Pure module: safe on the server, in client components and in tests.
 */
import type { CSSProperties } from "react";
import {
  DEFAULT_WALLPAPER,
  LEGACY_WALLPAPER_IDS,
  WALLPAPER_IDS,
  WALLPAPER_LABELS,
  type WallpaperId,
} from "@/lib/constants";

export { WALLPAPER_IDS, DEFAULT_WALLPAPER, type WallpaperId };

export interface WallpaperPreset {
  id: WallpaperId;
  name: string;
  /** Background layers; spread onto any element's `style`. */
  css: CSSProperties;
}

const w = (a: number) => `rgb(255 255 255 / ${a})`;

/** URL of the uploaded wallpaper (the route ignores the query; it only busts caches). */
export const WALLPAPER_UPLOAD_URL = "/api/branding/login-background";

/** Shared film grain (feTurbulence), as a CSS `url()`; render at ~5% opacity. */
export const WALLPAPER_GRAIN =
  `url("data:image/svg+xml,${encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180' viewBox='0 0 180 180'>" +
      "<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/>" +
      "<feColorMatrix type='saturate' values='0'/></filter>" +
      "<rect width='100%' height='100%' filter='url(#n)'/></svg>",
  )}")`;

/** Opacity for the grain layer. */
export const WALLPAPER_GRAIN_OPACITY = 0.05;

/** Style for a grain overlay element (absolute inset-0 on top of the wallpaper). */
export const WALLPAPER_GRAIN_STYLE: CSSProperties = {
  backgroundImage: WALLPAPER_GRAIN,
  backgroundSize: "180px 180px",
  backgroundRepeat: "repeat",
  opacity: WALLPAPER_GRAIN_OPACITY,
};

const PRESET_CSS: Record<WallpaperId, CSSProperties> = {
  // Soft overhead light falling off into black, a faint fill from the lower left.
  graphite: {
    backgroundColor: "#000",
    backgroundImage: [
      `radial-gradient(120% 75% at 50% -12%, ${w(0.17)} 0%, ${w(0.06)} 38%, transparent 68%)`,
      `radial-gradient(55% 45% at 0% 100%, ${w(0.06)} 0%, transparent 70%)`,
      `radial-gradient(40% 35% at 100% 70%, ${w(0.035)} 0%, transparent 70%)`,
      "linear-gradient(180deg, #0b0b0b 0%, #000 100%)",
    ].join(", "),
  },
  // A dark disc ringed by a thin corona, with a faint wide halo and sweep.
  eclipse: {
    backgroundColor: "#000",
    backgroundImage: [
      `radial-gradient(circle at 50% 38%, #000 0, #000 15vmin, ${w(0.4)} 15.6vmin, ${w(0.14)} 17.5vmin, ${w(0.05)} 24vmin, transparent 46vmin)`,
      `conic-gradient(from 210deg at 50% 38%, transparent 0deg, ${w(0.05)} 40deg, transparent 110deg, transparent 250deg, ${w(0.035)} 300deg, transparent 360deg)`,
      `radial-gradient(90% 70% at 50% 38%, ${w(0.06)} 0%, transparent 70%)`,
    ].join(", "),
  },
  // Horizontal mist bands drifting across the lower half.
  fog: {
    backgroundColor: "#030303",
    backgroundImage: [
      `radial-gradient(70% 22% at 25% 62%, ${w(0.09)} 0%, transparent 75%)`,
      `radial-gradient(60% 18% at 80% 72%, ${w(0.07)} 0%, transparent 75%)`,
      `radial-gradient(90% 25% at 55% 86%, ${w(0.06)} 0%, transparent 75%)`,
      `linear-gradient(180deg, transparent 0%, ${w(0.025)} 40%, ${w(0.07)} 62%, ${w(0.03)} 82%, transparent 100%)`,
    ].join(", "),
  },
  // Long curved light bands rising from below, like dunes at night.
  dune: {
    backgroundColor: "#000",
    backgroundImage: [
      `radial-gradient(130% 60% at 28% 112%, ${w(0.22)} 0%, ${w(0.07)} 45%, transparent 64%)`,
      `radial-gradient(110% 52% at 84% 106%, ${w(0.15)} 0%, ${w(0.04)} 45%, transparent 64%)`,
      `radial-gradient(170% 80% at 45% 128%, transparent 50%, ${w(0.07)} 56%, transparent 62%)`,
      `linear-gradient(180deg, #000 0%, #060606 70%, #0a0a0a 100%)`,
    ].join(", "),
  },
  // Almost pure black with the faintest centre lift.
  void: {
    backgroundColor: "#000",
    backgroundImage: `radial-gradient(90% 70% at 50% 40%, ${w(0.03)} 0%, transparent 70%)`,
  },
};

export const WALLPAPER_PRESETS: readonly WallpaperPreset[] = WALLPAPER_IDS.map((id) => ({
  id,
  name: WALLPAPER_LABELS[id],
  css: PRESET_CSS[id],
}));

export type ParsedWallpaper =
  | { type: "preset"; preset: WallpaperId }
  | { type: "upload"; url: string; file: string };

/** True for current preset ids. */
export function isWallpaperId(value: string): value is WallpaperId {
  return (WALLPAPER_IDS as readonly string[]).includes(value);
}

/** Map a current or legacy (dusk/porch/fog/plain) preset id to a current id; null if unknown. */
export function normalizeWallpaperId(value: string): WallpaperId | null {
  if (isWallpaperId(value)) return value;
  if (Object.prototype.hasOwnProperty.call(LEGACY_WALLPAPER_IDS, value)) {
    return LEGACY_WALLPAPER_IDS[value as keyof typeof LEGACY_WALLPAPER_IDS];
  }
  return null;
}

/**
 * Parse a stored login_background value. Unknown/empty values fall back to the default preset,
 * so a wallpaper always renders.
 */
export function parseWallpaper(value: string | null | undefined): ParsedWallpaper {
  const v = (value ?? "").trim();
  if (v.startsWith("file:") && v.length > "file:".length) {
    const file = v.slice("file:".length);
    return { type: "upload", file, url: `${WALLPAPER_UPLOAD_URL}?v=${encodeURIComponent(file)}` };
  }
  const id = v.startsWith("preset:") ? v.slice("preset:".length) : v;
  return { type: "preset", preset: normalizeWallpaperId(id) ?? DEFAULT_WALLPAPER };
}

export function getWallpaperPreset(id: string | null | undefined): WallpaperPreset {
  const norm = normalizeWallpaperId(id ?? "") ?? DEFAULT_WALLPAPER;
  return WALLPAPER_PRESETS.find((p) => p.id === norm)!;
}

/** Background style for a preset id (current or legacy); default preset when unknown. */
export function wallpaperStyle(id: string | null | undefined): CSSProperties {
  return getWallpaperPreset(id).css;
}
