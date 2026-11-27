import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export type Db = BetterSQLite3Database<typeof schema> & {
  $client: Database.Database;
};

export function dataDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.HOME_DATA_DIR ?? "./data");
}

export function uploadsDir(): string {
  return path.join(dataDir(), "uploads");
}

/**
 * Locate the drizzle migrations folder. Checks HOME_MIGRATIONS_DIR, then walks
 * up from the cwd looking for drizzle/meta/_journal.json so it works from the
 * repo root, .next/standalone, or a copied standalone bundle.
 */
export function findMigrationsFolder(startDir: string = process.cwd()): string | null {
  const override = process.env.HOME_MIGRATIONS_DIR;
  if (override && fs.existsSync(path.join(override, "meta", "_journal.json"))) {
    return path.resolve(override);
  }
  let dir = path.resolve(/*turbopackIgnore: true*/ startDir);
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, "drizzle");
    if (fs.existsSync(path.join(candidate, "meta", "_journal.json"))) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function applyMigrations(db: Db, folder: string | null) {
  if (!folder) {
    throw new Error(
      "Drizzle migrations folder not found. Set HOME_MIGRATIONS_DIR or run from the app directory.",
    );
  }
  migrate(db, { migrationsFolder: folder });
}

const globalForDb = globalThis as unknown as {
  __homeDb?: { db: Db; sqlite: Database.Database };
};

export function getDb(): Db {
  if (globalForDb.__homeDb) return globalForDb.__homeDb.db;

  const dir = dataDir();
  fs.mkdirSync(uploadsDir(), { recursive: true });

  const sqlite = new Database(path.join(dir, "home.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");

  const db = drizzle(sqlite, { schema });
  applyMigrations(db, findMigrationsFolder());

  globalForDb.__homeDb = { db, sqlite };
  return db;
}

/** In-memory database with migrations applied. For tests. */
export function createTestDb(): Db {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  applyMigrations(db, findMigrationsFolder());
  return db;
}
