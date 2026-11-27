import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { instanceSettings, users } from "@/lib/db/schema";
import { writeAudit } from "@/lib/db/audit";
import { hashPassword } from "./password";
import { createSession } from "./session";
import type { InstanceSettings } from "@/lib/db/schema";
import { DEFAULT_LOGIN_BACKGROUND } from "@/lib/constants";

export interface OnboardingInput {
  username: string;
  password: string;
  title: string;
  slogan: string;
  accent: string;
  logoPreset: string;
  loginMessage: string;
}

export class SetupConflictError extends Error {
  constructor() {
    super("Home is already set up");
    this.name = "SetupConflictError";
  }
}

/**
 * Create the first admin user and save instance settings atomically.
 * Throws SetupConflictError when any user already exists (checked inside the
 * transaction so concurrent requests cannot both win).
 */
export async function completeOnboarding(
  input: OnboardingInput,
  db: Db = getDb(),
): Promise<{ userId: string; token: string; settings: InstanceSettings }> {
  const userId = randomUUID();
  const passwordHash = hashPassword(input.password);
  const now = new Date();

  db.transaction((tx) => {
    const existing = tx
      .select({ id: users.id })
      .from(users)
      .limit(1)
      .get();
    if (existing) throw new SetupConflictError();

    tx.insert(users)
      .values({
        id: userId,
        username: input.username,
        passwordHash,
        createdAt: now,
      })
      .run();

    tx.insert(instanceSettings)
      .values({
        id: 1,
        title: input.title,
        slogan: input.slogan,
        accent: input.accent.toUpperCase(),
        logoType: "preset",
        logoPreset: input.logoPreset,
        logoFile: null,
        loginBackground: DEFAULT_LOGIN_BACKGROUND,
        loginMessage: input.loginMessage,
        onboardedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: instanceSettings.id,
        set: {
          title: input.title,
          slogan: input.slogan,
          accent: input.accent.toUpperCase(),
          logoType: "preset",
          logoPreset: input.logoPreset,
          logoFile: null,
          loginMessage: input.loginMessage,
          onboardedAt: now,
          updatedAt: now,
        },
      })
      .run();
  });

  const token = await createSession(userId, db);
  await writeAudit(
    { userId, action: "instance.setup", target: input.username },
    db,
  );

  const settingsRows = await db
    .select()
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1))
    .limit(1);
  return { userId, token, settings: settingsRows[0] };
}

export async function countUsers(db: Db = getDb()): Promise<number> {
  const rows = await db.select({ n: sql<number>`count(*)` }).from(users);
  return rows[0]?.n ?? 0;
}
