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

/**
 * Soft vignette: transparent centre darkening to black past the edges (stops beyond 100% keep
 * the corners deep grey rather than pure black). Always the top layer.
 */
const vignette = (at: string, from = 56) =>
  `radial-gradient(75% 70% at ${at}, transparent ${from}%, #000 140%)`;

const PRESET_CSS: Record<WallpaperId, CSSProperties> = {
  // Studio: a soft key light from above with a faint beam, side fills, a floor bounce and a vignette.
  graphite: {
    backgroundColor: "#000",
    backgroundImage: [
      vignette("50% 36%"),
      `conic-gradient(from 150deg at 50% -32%, transparent 0deg, ${w(0.045)} 30deg, transparent 60deg)`,
      `radial-gradient(72% 58% at 50% -14%, ${w(0.2)} 0%, ${w(0.08)} 42%, ${w(0.02)} 66%, transparent 82%)`,
      `radial-gradient(90% 34% at 50% 106%, ${w(0.075)} 0%, ${w(0.025)} 48%, transparent 80%)`,
      `radial-gradient(34% 58% at -6% 52%, ${w(0.035)} 0%, transparent 75%)`,
      `radial-gradient(34% 58% at 106% 52%, ${w(0.035)} 0%, transparent 75%)`,
      "linear-gradient(180deg, #121212 0%, #0a0a0a 36%, #060606 70%, #080808 100%)",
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
  // Layered horizontal haze: thin wide bands that thicken towards the bottom; the top stays dark.
  fog: {
    backgroundColor: "#030303",
    backgroundImage: [
      vignette("50% 30%", 60),
      `radial-gradient(70% 8% at 24% 46%, ${w(0.045)} 0%, ${w(0.02)} 45%, transparent 100%)`,
      `radial-gradient(80% 10% at 72% 55%, ${w(0.065)} 0%, ${w(0.028)} 45%, transparent 100%)`,
      `radial-gradient(95% 11% at 34% 65%, ${w(0.08)} 0%, ${w(0.035)} 45%, transparent 100%)`,
      `radial-gradient(85% 10% at 80% 74%, ${w(0.075)} 0%, ${w(0.032)} 45%, transparent 100%)`,
      `radial-gradient(115% 13% at 44% 84%, ${w(0.095)} 0%, ${w(0.04)} 45%, transparent 100%)`,
      `radial-gradient(130% 20% at 60% 100%, ${w(0.11)} 0%, ${w(0.045)} 45%, transparent 100%)`,
      "linear-gradient(180deg, #000 0%, #040404 34%, #0a0a0a 60%, #101010 80%, #0c0c0c 100%)",
    ].join(", "),
  },
  // Night dunes: dark ridges rising diagonally from the lower corners, each lit along its crest
  // (opaque greys, so nearer dunes hide farther ones), under a faint moonlit sky.
  dune: {
    backgroundColor: "#000",
    backgroundImage: [
      vignette("50% 30%", 58),
      // Front-left ridge.
      "radial-gradient(170% 130% at -30% 140%, #050505 0%, #080808 50%, #141414 57%, #222 59.4%, #2c2c2c 60%, transparent 60.4%)",
      // Front-right ridge.
      "radial-gradient(170% 140% at 130% 150%, #040404 0%, #070707 48%, #111 55.5%, #1c1c1c 57.5%, #242424 58%, transparent 58.4%)",
      // Middle ridge.
      "radial-gradient(200% 120% at 75% 125%, #030303 0%, #060606 42%, #0d0d0d 48.4%, #171717 49.6%, #1c1c1c 50%, transparent 50.5%)",
      // Far ridge.
      "radial-gradient(150% 100% at 10% 108%, #030303 0%, #050505 40%, #0a0a0a 46.5%, #121212 47.6%, #151515 48%, transparent 48.5%)",
      // Moonlight from the upper left.
      `radial-gradient(55% 45% at 18% -4%, ${w(0.08)} 0%, ${w(0.025)} 50%, transparent 80%)`,
      "linear-gradient(170deg, #0f0f0f 0%, #070707 40%, #030303 70%, #000 100%)",
    ].join(", "),
  },
  // Near-black with the faintest lift; the grain does the rest.
  void: {
    backgroundColor: "#000",
    backgroundImage: [
      `radial-gradient(80% 60% at 50% 32%, ${w(0.028)} 0%, transparent 70%)`,
      "linear-gradient(180deg, #050505 0%, #000 100%)",
    ].join(", "),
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
