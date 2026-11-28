import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  getSecretKey,
  loadOrCreateKeyFile,
  parseSecretKey,
  SecretDecryptError,
  SecretKeyError,
  secretHint,
} from "@/lib/secrets";

const key = randomBytes(32);
const savedEnv = { key: process.env.HOME_SECRET_KEY, dir: process.env.HOME_DATA_DIR };

afterEach(() => {
  if (savedEnv.key === undefined) delete process.env.HOME_SECRET_KEY;
  else process.env.HOME_SECRET_KEY = savedEnv.key;
  process.env.HOME_DATA_DIR = savedEnv.dir;
});

describe("secrets", () => {
  it("round-trips with a versioned envelope and random IVs", () => {
    const a = encryptSecret("ghp_supersecret", key);
    const b = encryptSecret("ghp_supersecret", key);
    expect(a).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(a).not.toBe(b);
    expect(decryptSecret(a, key)).toBe("ghp_supersecret");
    expect(decryptSecret(encryptSecret("", key), key)).toBe("");
    expect(decryptSecret(encryptSecret("ünïcødé 🔑", key), key)).toBe("ünïcødé 🔑");
  });

  it("detects tampering", () => {
    const env = encryptSecret("token-value", key);
    const [v, iv, tag, ct] = env.split(":");
    const flipped = Buffer.from(ct, "base64");
    flipped[0] ^= 0xff;
    expect(() => decryptSecret([v, iv, tag, flipped.toString("base64")].join(":"), key)).toThrow(SecretDecryptError);
    const badTag = Buffer.from(tag, "base64");
    badTag[3] ^= 0x01;
    expect(() => decryptSecret([v, iv, badTag.toString("base64"), ct].join(":"), key)).toThrow(SecretDecryptError);
    expect(() => decryptSecret(`v2:${iv}:${tag}:${ct}`, key)).toThrow(/unknown format/);
    expect(() => decryptSecret("garbage", key)).toThrow(SecretDecryptError);
  });

  it("fails with the wrong key", () => {
    const env = encryptSecret("x", key);
    expect(() => decryptSecret(env, randomBytes(32))).toThrow(SecretDecryptError);
  });

  it("validates HOME_SECRET_KEY with a clear error", () => {
    expect(() => parseSecretKey("not base64 !!")).toThrow(SecretKeyError);
    expect(() => parseSecretKey(randomBytes(16).toString("base64"))).toThrow(/exactly 32 bytes \(got 16\)/);
    expect(parseSecretKey(key.toString("base64")).equals(key)).toBe(true);
    process.env.HOME_SECRET_KEY = "short";
    expect(() => getSecretKey()).toThrow(/openssl rand -base64 32/);
    process.env.HOME_SECRET_KEY = key.toString("base64");
    expect(getSecretKey().equals(key)).toBe(true);
  });

  it("generates and reuses a key file in the data dir", () => {
    delete process.env.HOME_SECRET_KEY;
    const dir = mkdtempSync(path.join(tmpdir(), "home-secret-"));
    process.env.HOME_DATA_DIR = dir;
    const k1 = getSecretKey();
    const file = path.join(dir, "secret.key");
    expect(Buffer.from(readFileSync(file, "utf8").trim(), "base64").equals(k1)).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadOrCreateKeyFile(file).equals(k1)).toBe(true);
    const env = encryptSecret("abc");
    expect(decryptSecret(env)).toBe("abc");
  });

  it("hints only the last four characters", () => {
    expect(secretHint("ghp_1234567890abcd")).toBe("…abcd");
    expect(secretHint("abc")).toBe("…•••");
    expect(secretHint("")).toBe("");
    expect(secretHint(null)).toBe("");
  });
});
