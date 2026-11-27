import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/auth/password";

describe("password hashing", () => {
  it("produces the scrypt$N$r$p$salt$hash format", () => {
    const hash = hashPassword("correct horse battery");
    const parts = hash.split("$");
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe("scrypt");
    expect(parts[1]).toBe("16384");
    expect(parts[2]).toBe("8");
    expect(parts[3]).toBe("1");
    expect(parts[4].length).toBeGreaterThan(0);
    expect(parts[5].length).toBeGreaterThan(0);
  });

  it("verifies a correct password", () => {
    const hash = hashPassword("sup3r-secret-pw");
    expect(verifyPassword("sup3r-secret-pw", hash)).toBe(true);
  });

  it("rejects a wrong password", () => {
    const hash = hashPassword("sup3r-secret-pw");
    expect(verifyPassword("wrong-password", hash)).toBe(false);
  });

  it("uses a unique salt per hash", () => {
    const a = hashPassword("same-password");
    const b = hashPassword("same-password");
    expect(a).not.toBe(b);
    expect(a.split("$")[4]).not.toBe(b.split("$")[4]);
    expect(verifyPassword("same-password", a)).toBe(true);
    expect(verifyPassword("same-password", b)).toBe(true);
  });

  it("rejects malformed hashes", () => {
    for (const bad of [
      "",
      "plaintext",
      "scrypt",
      "scrypt$16384$8$1$c2FsdA", // missing hash part
      "scrypt$16384$8$1$c2FsdA$aGFzaA$extra",
      "bcrypt$16384$8$1$c2FsdA$aGFzaA",
      "scrypt$abc$8$1$c2FsdA$aGFzaA",
      "scrypt$16384$8$1$!!!not-base64!!!$aGFzaA",
      "scrypt$3$8$1$c2FsdA$aGFzaA", // N not a power of two
    ]) {
      expect(verifyPassword("anything", bad)).toBe(false);
    }
  });

  it("rejects a tampered hash", () => {
    const hash = hashPassword("sup3r-secret-pw");
    const parts = hash.split("$");
    parts[5] = Buffer.from("tampered").toString("base64");
    expect(verifyPassword("sup3r-secret-pw", parts.join("$"))).toBe(false);
  });
});
