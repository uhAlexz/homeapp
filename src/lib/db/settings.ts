import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "./client";
import { instanceSettings, type InstanceSettings } from "./schema";
import { parseLoginBackground } from "@/lib/login-background";
import { LEGACY_WALLPAPER_IDS, LOGO_PRESETS, WALLPAPER_IDS } from "@/lib/constants";
import { normalizeWallpaperId } from "@/lib/wallpapers";
import { gridPrefsSchema, parseGridPrefs } from "@/lib/grid-prefs";

export const SETTINGS_ID = 1;

const accentSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Accent must be a hex color like #FAFAFA");

export const settingsPatchSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(40, "Title is too long"),
  slogan: z.string().max(120, "Slogan is too long"),
  accent: accentSchema,
  logoPreset: z.enum(LOGO_PRESETS),
  loginMessage: z.string().max(200, "Login message is too long"),
  /** Wallpaper preset id; legacy v1 ids (dusk/porch/fog/plain) are accepted and mapped. */
  loginBackgroundPreset: z
    .enum([...WALLPAPER_IDS, ...(Object.keys(LEGACY_WALLPAPER_IDS) as (keyof typeof LEGACY_WALLPAPER_IDS)[])])
    .transform((v) => normalizeWallpaperId(v)!),
  /** Home app-grid prefs; sent keys merge into the stored object. */
  gridPrefs: gridPrefsSchema,
});

/** Accepted input (legacy wallpaper ids allowed). */
export type SettingsPatch = z.input<typeof settingsPatchSchema>;

export async function getInstanceSettings(db: Db = getDb()): Promise<InstanceSettings> {
  await db
    .insert(instanceSettings)
    .values({ id: SETTINGS_ID, updatedAt: new Date() })
    .onConflictDoNothing();
  const rows = await db
    .select()
    .from(instanceSettings)
    .where(eq(instanceSettings.id, SETTINGS_ID))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("Instance settings row missing");
  return row;
}

export async function updateInstanceSettings(
  patch: Partial<SettingsPatch>,
  db: Db = getDb(),
): Promise<InstanceSettings> {
  const parsed = settingsPatchSchema.partial().parse(patch);
  // Ensure the singleton row exists — on a fresh database the UPDATE below
  // would otherwise match zero rows and the defaults would be returned.
  const before = await getInstanceSettings(db);
  const update: Partial<typeof instanceSettings.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (parsed.title !== undefined) update.title = parsed.title;
  if (parsed.slogan !== undefined) update.slogan = parsed.slogan;
  if (parsed.accent !== undefined) update.accent = parsed.accent.toUpperCase();
  if (parsed.logoPreset !== undefined) {
    update.logoPreset = parsed.logoPreset;
    update.logoType = "preset";
    update.logoFile = null;
  }
  if (parsed.loginMessage !== undefined) update.loginMessage = parsed.loginMessage;
  if (parsed.loginBackgroundPreset !== undefined) {
    update.loginBackground = `preset:${parsed.loginBackgroundPreset}`;
  }
  if (parsed.gridPrefs !== undefined) {
    // Keys merge: a PATCH can carry only the pref it changes (e.g. just "order").
    // parseGridPrefs drops any stale/garbage keys that snuck into the column.
    update.gridPrefs = { ...parseGridPrefs(before.gridPrefs), ...parsed.gridPrefs };
  }
  await db
    .update(instanceSettings)
    .set(update)
    .where(eq(instanceSettings.id, SETTINGS_ID));
  return getInstanceSettings(db);
}

/** Store an uploaded logo file. Returns the previously stored file (if any). */
export async function setLogoUpload(
  fileName: string,
  db: Db = getDb(),
): Promise<string | null> {
  const before = await getInstanceSettings(db);
  await db
    .update(instanceSettings)
    .set({ logoType: "upload", logoFile: fileName, updatedAt: new Date() })
    .where(eq(instanceSettings.id, SETTINGS_ID));
  return before.logoType === "upload" ? before.logoFile : null;
}

/** Store an uploaded login background file. Returns the previous file (if any). */
export async function setLoginBackgroundUpload(
  fileName: string,
  db: Db = getDb(),
): Promise<string | null> {
  const before = await getInstanceSettings(db);
  const prev = parseLoginBackground(before.loginBackground);
  await db
    .update(instanceSettings)
    .set({
      loginBackground: `file:${fileName}`,
      updatedAt: new Date(),
    })
    .where(eq(instanceSettings.id, SETTINGS_ID));
  return prev.kind === "file" ? prev.file : null;
}

export { parseLoginBackground };
export type { ParsedLoginBackground } from "@/lib/login-background";
