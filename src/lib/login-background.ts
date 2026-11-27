import { normalizeWallpaperId } from "@/lib/wallpapers";

export type ParsedLoginBackground =
  | { kind: "preset"; name: string }
  | { kind: "file"; file: string }
  | { kind: "unknown" };

/**
 * Parse the stored login_background value ("preset:<name>" or "file:<name>").
 * Legacy v1 preset names (dusk/porch/fog/plain) are mapped to the v2 wallpaper ids.
 * New code should prefer `parseWallpaper` from src/lib/wallpapers.ts.
 */
export function parseLoginBackground(value: string): ParsedLoginBackground {
  if (value.startsWith("preset:")) {
    const name = normalizeWallpaperId(value.slice("preset:".length));
    return name ? { kind: "preset", name } : { kind: "unknown" };
  }
  if (value.startsWith("file:")) {
    return { kind: "file", file: value.slice("file:".length) };
  }
  return { kind: "unknown" };
}
