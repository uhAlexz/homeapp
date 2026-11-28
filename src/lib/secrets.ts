import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/db/client";

/**
 * Secrets at rest: AES-256-GCM with a versioned envelope
 * `v1:<iv b64>:<tag b64>:<ciphertext b64>`.
 *
 * Key source (first match wins):
 *  1. HOME_SECRET_KEY — base64 encoding of exactly 32 random bytes.
 *  2. HOME_DATA_DIR/secret.key — generated on first use (mode 0600).
 *
 * Plaintext secrets never leave the server: APIs return `secretHint()`.
 */

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export class SecretKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretKeyError";
  }
}

export class SecretDecryptError extends Error {
  constructor(message = "Could not decrypt the stored secret. The key may have changed or the value was tampered with.") {
    super(message);
    this.name = "SecretDecryptError";
  }
}

export function parseSecretKey(raw: string, source = "HOME_SECRET_KEY"): Buffer {
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) {
    throw new SecretKeyError(
      `${source} must be base64 (32 random bytes). Generate one with: openssl rand -base64 32`,
    );
  }
  const key = Buffer.from(trimmed.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (key.length !== KEY_BYTES) {
    throw new SecretKeyError(
      `${source} must decode to exactly 32 bytes (got ${key.length}). Generate one with: openssl rand -base64 32`,
    );
  }
  return key;
}

export function secretKeyPath(dir: string = dataDir()): string {
  return path.join(dir, "secret.key");
}

/** Load (or create) the key file. Exported for tests. */
export function loadOrCreateKeyFile(file: string): Buffer {
  if (fs.existsSync(file)) {
    return parseSecretKey(fs.readFileSync(file, "utf8"), file);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const key = randomBytes(KEY_BYTES);
  try {
    // wx: never clobber a key another process just wrote.
    fs.writeFileSync(file, key.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      return parseSecretKey(fs.readFileSync(file, "utf8"), file);
    }
    throw err;
  }
  try {
    fs.chmodSync(file, 0o600); // no-op on Windows
  } catch {
    /* ignore */
  }
  return key;
}

const globalForKey = globalThis as unknown as { __homeSecretKey?: { id: string; key: Buffer } };

/** Resolve the active key. Cached per (env key | data dir). */
export function getSecretKey(): Buffer {
  const env = process.env.HOME_SECRET_KEY;
  const id = env ? `env:${env}` : `file:${secretKeyPath()}`;
  const cached = globalForKey.__homeSecretKey;
  if (cached && cached.id === id) return cached.key;
  const key = env ? parseSecretKey(env) : loadOrCreateKeyFile(secretKeyPath());
  globalForKey.__homeSecretKey = { id, key };
  return key;
}

export function encryptSecret(plain: string, key: Buffer = getSecretKey()): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":");
}

export function decryptSecret(envelope: string, key: Buffer = getSecretKey()): string {
  const parts = envelope.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new SecretDecryptError("Stored secret has an unknown format.");
  }
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const ct = Buffer.from(parts[3], "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new SecretDecryptError("Stored secret has an unknown format.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretDecryptError();
  }
}

/** Last 4 characters with a leading ellipsis, safe to show in the UI. */
export function secretHint(plain: string | null | undefined): string {
  if (!plain) return "";
  const s = plain.trim();
  if (s.length <= 4) return "…" + "•".repeat(Math.max(1, s.length));
  return "…" + s.slice(-4);
}
