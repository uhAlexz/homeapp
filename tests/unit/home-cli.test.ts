import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { scryptSync, timingSafeEqual } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * cli/home.mjs is plain Node (not TS-compiled) — exercised through the
 * child process against a temp HOME_DATA_DIR with a seeded database.
 */

const CLI = path.resolve("cli/home.mjs");
let dir: string;

function run(args: string[], env: Record<string, string> = {}): string {
  return execFileSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, HOME_DATA_DIR: dir, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function dbPath() {
  return path.join(dir, "home.db");
}

function seed() {
  const db = new Database(dbPath());
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE webauthn_credentials (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, credential_id TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports TEXT, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER);
    INSERT INTO users VALUES ('u1', 'admin', 'oldhash', 0);
    INSERT INTO sessions VALUES ('s1', 'u1', 9999999999999, 0), ('s2', 'u1', 9999999999999, 0);
    INSERT INTO webauthn_credentials (id, user_id, credential_id, public_key, name, created_at) VALUES ('p1', 'u1', 'cid', 'pk', 'laptop', 0);
  `);
  db.close();
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "home-cli-test-"));
  seed();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("home CLI", () => {
  it("status prints the admin and table counts", () => {
    const out = run(["status"]);
    expect(out).toContain("admin");
    expect(out).toContain("Sessions live:   2");
    expect(out).toContain("Passkeys");
  });

  it("reset-password writes a verifiable hash and revokes sessions", () => {
    const out = run(["reset-password", "--password", "newsecret123"]);
    expect(out).toContain("admin");

    const db = new Database(dbPath(), { readonly: true });
    const row = db.prepare("SELECT password_hash FROM users WHERE username='admin'").get() as { password_hash: string };
    const parts = row.password_hash.split("$");
    expect(parts[0]).toBe("scrypt");
    const ok = timingSafeEqual(
      scryptSync("newsecret123", Buffer.from(parts[4], "base64"), 64, {
        N: Number(parts[1]),
        r: Number(parts[2]),
        p: Number(parts[3]),
      }),
      Buffer.from(parts[5], "base64"),
    );
    expect(ok).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    db.close();
  });

  it("reset-password rejects short passwords", () => {
    expect(() => run(["reset-password", "--password", "short"])).toThrow();
    const db = new Database(dbPath(), { readonly: true });
    expect(db.prepare("SELECT password_hash FROM users").get()).toEqual({ password_hash: "oldhash" });
    db.close();
  });

  it("generates a usable random password non-interactively", () => {
    const out = run(["reset-password"]);
    const match = out.match(/\n\s{4}(\S+)\n/);
    expect(match).not.toBeNull();
    const db = new Database(dbPath(), { readonly: true });
    const row = db.prepare("SELECT password_hash FROM users").get() as { password_hash: string };
    const parts = row.password_hash.split("$");
    const ok = timingSafeEqual(
      scryptSync(match![1], Buffer.from(parts[4], "base64"), 64, {
        N: Number(parts[1]),
        r: Number(parts[2]),
        p: Number(parts[3]),
      }),
      Buffer.from(parts[5], "base64"),
    );
    expect(ok).toBe(true);
    db.close();
  });

  it("logout empties sessions; passkeys clear wipes credentials", () => {
    expect(run(["logout"])).toContain("2");
    expect(run(["passkeys", "clear"])).toContain("1");
    const db = new Database(dbPath(), { readonly: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM webauthn_credentials").get()).toEqual({ n: 0 });
    db.close();
  });

  it("mcp-token reports the env value or its absence", () => {
    expect(run(["mcp-token"], { HOME_MCP_TOKEN: "" })).toContain("isn't set");
    expect(run(["mcp-token"], { HOME_MCP_TOKEN: "tok_abc" })).toContain("tok_abc");
  });

  it("reset deletes the database files with the flag", () => {
    expect(run(["reset", "--yes-i-am-sure"])).toContain("deleted");
    expect(() => new Database(dbPath(), { readonly: true, fileMustExist: true })).toThrow();
  });
});
