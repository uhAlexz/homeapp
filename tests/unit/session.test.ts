import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import {
  createSession,
  deleteSession,
  getSessionUser,
  purgeExpiredSessions,
} from "@/lib/auth/session";
import { randomUUID } from "node:crypto";

let db: Db;

async function makeUser(username = "alice"): Promise<string> {
  const id = randomUUID();
  await db.insert(users).values({
    id,
    username,
    passwordHash: "scrypt$16384$8$1$c2FsdA$aGFzaA",
    createdAt: new Date(),
  });
  return id;
}

beforeEach(() => {
  db = createTestDb();
});

describe("sessions", () => {
  it("creates a session and looks up the user", async () => {
    const userId = await makeUser();
    const token = await createSession(userId, db);
    const user = await getSessionUser(token, db);
    expect(user?.id).toBe(userId);
    expect(user?.username).toBe("alice");
  });

  it("stores only the sha256 of the token", async () => {
    const userId = await makeUser();
    const token = await createSession(userId, db);
    const rows = await db.select().from(sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(token);
    expect(rows[0].id).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns null for unknown or missing tokens", async () => {
    await makeUser();
    expect(await getSessionUser("nope", db)).toBeNull();
    expect(await getSessionUser(undefined, db)).toBeNull();
    expect(await getSessionUser(null, db)).toBeNull();
  });

  it("expires sessions and deletes them on lookup", async () => {
    const userId = await makeUser();
    const token = await createSession(userId, db);
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.userId, userId));
    expect(await getSessionUser(token, db)).toBeNull();
    const rows = await db.select().from(sessions);
    expect(rows).toHaveLength(0);
  });

  it("renews expiry when less than 15 days remain", async () => {
    const userId = await makeUser();
    const token = await createSession(userId, db);
    const soon = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    await db.update(sessions).set({ expiresAt: soon }).where(eq(sessions.userId, userId));
    await getSessionUser(token, db);
    const rows = await db.select().from(sessions);
    const remaining = rows[0].expiresAt.getTime() - Date.now();
    expect(remaining).toBeGreaterThan(25 * 24 * 60 * 60 * 1000);
  });

  it("does not renew when more than 15 days remain", async () => {
    const userId = await makeUser();
    const token = await createSession(userId, db);
    const later = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    await db.update(sessions).set({ expiresAt: later }).where(eq(sessions.userId, userId));
    await getSessionUser(token, db);
    const rows = await db.select().from(sessions);
    expect(Math.abs(rows[0].expiresAt.getTime() - later.getTime())).toBeLessThan(2000);
  });

  it("deletes a session", async () => {
    const userId = await makeUser();
    const token = await createSession(userId, db);
    await deleteSession(token, db);
    expect(await getSessionUser(token, db)).toBeNull();
  });

  it("cascades when the user is deleted", async () => {
    const userId = await makeUser();
    await createSession(userId, db);
    await db.delete(users).where(eq(users.id, userId));
    const rows = await db.select().from(sessions);
    expect(rows).toHaveLength(0);
  });

  it("purges only expired sessions", async () => {
    const userId = await makeUser();
    const token = await createSession(userId, db);
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.userId, userId));
    const purged = await purgeExpiredSessions(db);
    expect(purged).toBe(1);
    expect(await getSessionUser(token, db)).toBeNull();
  });
});
