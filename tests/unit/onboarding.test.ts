import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type Db } from "@/lib/db/client";
import { users, instanceSettings } from "@/lib/db/schema";
import {
  completeOnboarding,
  countUsers,
  SetupConflictError,
  type OnboardingInput,
} from "@/lib/auth/onboarding";
import { getSessionUser } from "@/lib/auth/session";
import { eq } from "drizzle-orm";

let db: Db;

const input: OnboardingInput = {
  username: "admin",
  password: "a-very-long-password",
  title: "The Manor",
  slogan: "Home sweet home.",
  accent: "#4fc3d9",
  logoPreset: "server",
  loginMessage: "Welcome back.",
};

beforeEach(() => {
  db = createTestDb();
});

describe("onboarding", () => {
  it("creates the first admin, settings and a session", async () => {
    const result = await completeOnboarding(input, db);
    expect(result.userId).toBeTruthy();
    expect(result.token).toBeTruthy();

    const userRows = await db.select().from(users);
    expect(userRows).toHaveLength(1);
    expect(userRows[0].username).toBe("admin");
    expect(userRows[0].passwordHash).toMatch(/^scrypt\$/);

    const settings = await db
      .select()
      .from(instanceSettings)
      .where(eq(instanceSettings.id, 1));
    expect(settings[0].title).toBe("The Manor");
    expect(settings[0].accent).toBe("#4FC3D9");
    expect(settings[0].logoPreset).toBe("server");
    expect(settings[0].onboardedAt).not.toBeNull();

    const sessionUser = await getSessionUser(result.token, db);
    expect(sessionUser?.id).toBe(result.userId);
    expect(await countUsers(db)).toBe(1);
  });

  it("rejects a second setup with a conflict", async () => {
    await completeOnboarding(input, db);
    await expect(completeOnboarding(input, db)).rejects.toBeInstanceOf(
      SetupConflictError,
    );
    expect(await countUsers(db)).toBe(1);
  });

  it("does not leave a partial user when setup conflicts", async () => {
    // Pre-create a user directly, then attempt onboarding.
    await db.insert(users).values({
      id: "existing",
      username: "existing",
      passwordHash: "x",
      createdAt: new Date(),
    });
    await expect(completeOnboarding(input, db)).rejects.toBeInstanceOf(
      SetupConflictError,
    );
    const rows = await db.select().from(users);
    expect(rows).toHaveLength(1);
    expect(rows[0].username).toBe("existing");
  });
});
