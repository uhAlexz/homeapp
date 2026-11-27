export const APP_VERSION = "0.1.0";

/**
 * Instance accent presets. The accent only tints the logo tile and the PWA icon —
 * never chrome or buttons (design system v2).
 */
export const ACCENT_PRESETS = [
  { name: "White", value: "#FAFAFA" },
  { name: "Silver", value: "#A1A1AA" },
  { name: "Green", value: "#22C55E" },
  { name: "Blue", value: "#3B82F6" },
  { name: "Violet", value: "#8B5CF6" },
  { name: "Rose", value: "#F43F5E" },
] as const;

export const DEFAULT_ACCENT = "#FAFAFA";

export const LOGO_PRESETS = [
  "house",
  "server",
  "cpu",
  "hard-drive",
  "cloud",
  "router",
  "box",
  "flame",
  "leaf",
  "moon",
  "mountain",
  "sparkles",
] as const;

export type LogoPreset = (typeof LOGO_PRESETS)[number];

export const LOGO_PRESET_LABELS: Record<LogoPreset, string> = {
  house: "House",
  server: "Server",
  cpu: "Processor",
  "hard-drive": "Drive",
  cloud: "Cloud",
  router: "Router",
  box: "Box",
  flame: "Flame",
  leaf: "Leaf",
  moon: "Moon",
  mountain: "Mountain",
  sparkles: "Sparkles",
};

/** Generated wallpaper presets (CSS lives in src/lib/wallpapers.ts). Used on Home and login. */
export const WALLPAPER_IDS = ["graphite", "eclipse", "fog", "dune", "void"] as const;
export type WallpaperId = (typeof WALLPAPER_IDS)[number];

export const WALLPAPER_LABELS: Record<WallpaperId, string> = {
  graphite: "Graphite",
  eclipse: "Eclipse",
  fog: "Fog",
  dune: "Dune",
  void: "Void",
};

/** v1 login background presets, still accepted when reading/patching settings. */
export const LEGACY_WALLPAPER_IDS = {
  dusk: "graphite",
  porch: "dune",
  fog: "fog",
  plain: "void",
} as const satisfies Record<string, WallpaperId>;

export const DEFAULT_WALLPAPER: WallpaperId = "graphite";
/** Default stored value of instance_settings.login_background. */
export const DEFAULT_LOGIN_BACKGROUND = `preset:${DEFAULT_WALLPAPER}`;

/** @deprecated Use WALLPAPER_IDS. Kept so v1 settings UI compiles. */
export const LOGIN_BG_PRESETS = WALLPAPER_IDS;
/** @deprecated Use WallpaperId. */
export type LoginBgPreset = WallpaperId;
/** @deprecated Use WALLPAPER_LABELS. */
export const LOGIN_BG_LABELS = WALLPAPER_LABELS;

export const DEFAULT_TITLE = "Home";
export const DEFAULT_SLOGAN = "There's nothing like Home.";
