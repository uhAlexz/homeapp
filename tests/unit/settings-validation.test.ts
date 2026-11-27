import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type Db } from "@/lib/db/client";
import {
  getInstanceSettings,
  updateInstanceSettings,
} from "@/lib/db/settings";

let db: Db;

beforeEach(() => {
  db = createTestDb();
});

describe("settings validation", () => {
  it("accepts a valid partial patch", async () => {
    const s = await updateInstanceSettings(
      { title: "Manor", slogan: "Home is where the heart is.", accent: "#123abc" },
      db,
    );
    expect(s.title).toBe("Manor");
    expect(s.slogan).toBe("Home is where the heart is.");
    expect(s.accent).toBe("#123ABC");
  });

  it("rejects an empty title", async () => {
    await expect(updateInstanceSettings({ title: "" }, db)).rejects.toThrow();
    await expect(updateInstanceSettings({ title: "   " }, db)).rejects.toThrow();
  });

  it("rejects titles over 40 chars", async () => {
    await expect(
      updateInstanceSettings({ title: "x".repeat(41) }, db),
    ).rejects.toThrow();
  });

  it("rejects slogans over 120 chars", async () => {
    await expect(
      updateInstanceSettings({ slogan: "x".repeat(121) }, db),
    ).rejects.toThrow();
  });

  it("rejects malformed accents", async () => {
    for (const accent of ["red", "#FFF", "#12345", "123456", "#GGGGGG", ""]) {
      await expect(updateInstanceSettings({ accent }, db)).rejects.toThrow();
    }
  });

  it("rejects login messages over 200 chars", async () => {
    await expect(
      updateInstanceSettings({ loginMessage: "x".repeat(201) }, db),
    ).rejects.toThrow();
  });

  it("rejects unknown logo presets", async () => {
    await expect(
      updateInstanceSettings({ logoPreset: "dragon" as never }, db),
    ).rejects.toThrow();
  });

  it("rejects unknown login background presets", async () => {
    await expect(
      updateInstanceSettings({ loginBackgroundPreset: "sunset" as never }, db),
    ).rejects.toThrow();
  });

  it("stores preset login backgrounds in parseable form", async () => {
    const s = await updateInstanceSettings({ loginBackgroundPreset: "fog" }, db);
    expect(s.loginBackground).toBe("preset:fog");
  });

  it("accepts every v2 wallpaper preset", async () => {
    for (const id of ["graphite", "eclipse", "fog", "dune", "void"] as const) {
      const s = await updateInstanceSettings({ loginBackgroundPreset: id }, db);
      expect(s.loginBackground).toBe(`preset:${id}`);
    }
  });

  it("maps legacy v1 login background presets to v2 wallpapers", async () => {
    const cases = { dusk: "graphite", porch: "dune", fog: "fog", plain: "void" } as const;
    for (const [legacy, id] of Object.entries(cases)) {
      const s = await updateInstanceSettings(
        { loginBackgroundPreset: legacy as keyof typeof cases },
        db,
      );
      expect(s.loginBackground).toBe(`preset:${id}`);
    }
  });

  it("defaults the login background to the graphite wallpaper", async () => {
    const s = await getInstanceSettings(db);
    expect(s.loginBackground).toBe("preset:graphite");
  });

  it("keeps defaults for untouched fields", async () => {
    await updateInstanceSettings({ title: "New name" }, db);
    const s = await getInstanceSettings(db);
    expect(s.title).toBe("New name");
    expect(s.slogan).toBe("There's nothing like Home.");
    expect(s.accent).toBe("#FAFAFA");
  });
});
