import { describe, expect, it } from "vitest";
import {
  WALLPAPER_GRAIN,
  WALLPAPER_IDS,
  WALLPAPER_PRESETS,
  getWallpaperPreset,
  normalizeWallpaperId,
  parseWallpaper,
} from "@/lib/wallpapers";
import { parseLoginBackground } from "@/lib/login-background";

describe("wallpapers", () => {
  it("defines every preset id, monochrome only", () => {
    expect(WALLPAPER_PRESETS.map((p) => p.id)).toEqual([...WALLPAPER_IDS]);
    for (const p of WALLPAPER_PRESETS) {
      const css = JSON.stringify(p.css);
      expect(p.name.length).toBeGreaterThan(0);
      // Only greys: rgb(255 255 255 / a) light and #000-ish hex.
      for (const m of css.matchAll(/rgba?\(([^)]*)\)/g)) {
        expect(m[1].startsWith("255 255 255"), `${p.id}: ${m[0]}`).toBe(true);
      }
      for (const m of css.matchAll(/#([0-9a-f]{3,6})\b/gi)) {
        const hex = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
        expect(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), `${p.id}: #${m[1]}`).toBe(true);
      }
    }
    expect(WALLPAPER_GRAIN).toContain("feTurbulence");
  });

  it("parses presets, legacy ids and uploads", () => {
    expect(parseWallpaper("preset:eclipse")).toEqual({ type: "preset", preset: "eclipse" });
    expect(parseWallpaper("preset:dusk")).toEqual({ type: "preset", preset: "graphite" });
    expect(parseWallpaper("preset:porch")).toEqual({ type: "preset", preset: "dune" });
    expect(parseWallpaper("preset:fog")).toEqual({ type: "preset", preset: "fog" });
    expect(parseWallpaper("preset:plain")).toEqual({ type: "preset", preset: "void" });
    expect(parseWallpaper("preset:unknown")).toEqual({ type: "preset", preset: "graphite" });
    expect(parseWallpaper("")).toEqual({ type: "preset", preset: "graphite" });
    expect(parseWallpaper(null)).toEqual({ type: "preset", preset: "graphite" });
    expect(parseWallpaper("file:abc.png")).toEqual({
      type: "upload",
      file: "abc.png",
      url: "/api/branding/login-background?v=abc.png",
    });
  });

  it("normalizes ids and looks up presets", () => {
    expect(normalizeWallpaperId("void")).toBe("void");
    expect(normalizeWallpaperId("porch")).toBe("dune");
    expect(normalizeWallpaperId("toString")).toBeNull();
    expect(getWallpaperPreset("nope").id).toBe("graphite");
  });

  it("keeps the v1 parseLoginBackground shape, mapping legacy ids", () => {
    expect(parseLoginBackground("preset:dusk")).toEqual({ kind: "preset", name: "graphite" });
    expect(parseLoginBackground("preset:dune")).toEqual({ kind: "preset", name: "dune" });
    expect(parseLoginBackground("preset:sunset")).toEqual({ kind: "unknown" });
    expect(parseLoginBackground("file:x.webp")).toEqual({ kind: "file", file: "x.webp" });
  });
});
