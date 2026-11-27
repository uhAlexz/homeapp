export const APP_VERSION = "0.1.0";

export const ACCENT_PRESETS = [
  { name: "Porch", value: "#F2B544" },
  { name: "Lagoon", value: "#4FC3D9" },
  { name: "Fern", value: "#6DD39A" },
  { name: "Iris", value: "#9C8CFF" },
  { name: "Coral", value: "#FF8A7A" },
  { name: "Slate", value: "#A7B4C8" },
] as const;

export const DEFAULT_ACCENT = "#F2B544";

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

export const LOGIN_BG_PRESETS = ["dusk", "porch", "fog", "plain"] as const;
export type LoginBgPreset = (typeof LOGIN_BG_PRESETS)[number];

export const LOGIN_BG_LABELS: Record<LoginBgPreset, string> = {
  dusk: "Dusk",
  porch: "Porch",
  fog: "Fog",
  plain: "Plain",
};

export const DEFAULT_TITLE = "Home";
export const DEFAULT_SLOGAN = "There's nothing like Home.";
