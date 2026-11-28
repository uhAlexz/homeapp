import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
  VerifiedAuthenticationResponse,
  VerifiedRegistrationResponse,
} from "@simplewebauthn/server";
import { createTestDb, type Db } from "@/lib/db/client";
import { users, webauthnCredentials, type User } from "@/lib/db/schema";
import { createSession, getSessionUser } from "@/lib/auth/session";
import { ServiceError } from "@/lib/errors";
import {
  deletePasskey,
  generateAuthOpts,
  generateRegistrationOpts,
  listPasskeys,
  renamePasskey,
  rpIDFromRequest,
  verifyAuth,
  verifyRegistration,
} from "@/lib/auth/webauthn";

const ORIGIN = "https://home.local:3000";
const req = { headers: new Headers({ host: "home.local:3000", origin: ORIGIN }) };

let db: Db;

process.env.HOME_SECRET_KEY ??= randomBytes(32).toString("base64url");
delete process.env.HOME_PASSKEY_STUB;

beforeEach(() => {
  db = createTestDb();
  process.env.HOME_SECRET_KEY ??= randomBytes(32).toString("base64url");
  delete process.env.HOME_PASSKEY_STUB;
});

async function makeUser(username = "alice"): Promise<User> {
  const row: User = {
    id: randomUUID(),
    username,
    passwordHash: "scrypt$16384$8$1$c2FsdA$aGFzaA",
    createdAt: new Date(),
  };
  await db.insert(users).values(row);
  return row;
}

async function makeCredential(userId: string, credentialId = "cred-1", counter = 0) {
  const row = {
    id: randomUUID(),
    userId,
    credentialId,
    publicKey: Buffer.from([9, 8, 7]).toString("base64url"),
    counter,
    transports: ["internal"],
    name: "Passkey",
    createdAt: new Date(),
    lastUsedAt: null,
  };
  await db.insert(webauthnCredentials).values(row);
  return row;
}

function verifiedRegistration(credentialId: string, counter = 0): VerifiedRegistrationResponse {
  return {
    verified: true,
    registrationInfo: {
      fmt: "none",
      aaguid: "",
      credential: {
        id: credentialId,
        publicKey: new Uint8Array([1, 2, 3]),
        counter,
        transports: ["internal"],
      },
      credentialType: "public-key",
      attestationObject: new Uint8Array(0),
      userVerified: true,
      credentialDeviceType: "singleDevice",
      credentialBackedUp: false,
      origin: ORIGIN,
      rpID: "home.local",
    },
  };
}

function verifiedAuth(credentialId: string, newCounter: number): VerifiedAuthenticationResponse {
  return {
    verified: true,
    authenticationInfo: {
      credentialID: credentialId,
      newCounter,
      userVerified: true,
      credentialDeviceType: "singleDevice",
      credentialBackedUp: false,
      origin: ORIGIN,
      rpID: "home.local",
    },
  };
}

const regResponse = (id: string) =>
  ({ id, rawId: id }) as unknown as RegistrationResponseJSON;
const authResponse = (id: string) =>
  ({ id, rawId: id }) as unknown as AuthenticationResponseJSON;

describe("webauthn", () => {
  it("derives the rpID from the request host", () => {
    expect(rpIDFromRequest(req)).toBe("home.local");
    expect(
      rpIDFromRequest({ headers: new Headers({ "x-forwarded-host": "home.example.ts.net" }) }),
    ).toBe("home.example.ts.net");
    expect(rpIDFromRequest({ headers: new Headers() })).toBe("localhost");
  });

  it("generates registration options: rpID, challenge, excludeCredentials", async () => {
    const user = await makeUser();
    await makeCredential(user.id, "existing-cred");
    const { options, challengeCookie } = await generateRegistrationOpts(user, req, db);
    expect(options.rp.id).toBe("home.local");
    expect(options.rp.name).toBe("Home");
    expect(options.user.name).toBe("alice");
    expect(typeof options.challenge).toBe("string");
    expect(options.challenge.length).toBeGreaterThan(10);
    expect(options.excludeCredentials).toEqual([
      { id: "existing-cred", transports: ["internal"], type: "public-key" },
    ]);
    expect(challengeCookie.split(".")).toHaveLength(2);
  });

  it("scopes auth options to the named user's credentials, or discoverable", async () => {
    const user = await makeUser();
    await makeCredential(user.id, "cred-a");
    const scoped = await generateAuthOpts("alice", req, db);
    expect(scoped.options.allowCredentials).toEqual([
      { id: "cred-a", transports: ["internal"], type: "public-key" },
    ]);
    const unknown = await generateAuthOpts("ghost", req, db);
    expect(unknown.options.allowCredentials).toBeUndefined();
    const anon = await generateAuthOpts(undefined, req, db);
    expect(anon.options.allowCredentials).toBeUndefined();
    expect(anon.options.rpId).toBe("home.local");
  });

  it("stores a credential row when registration verifies", async () => {
    const user = await makeUser();
    const { challengeCookie } = await generateRegistrationOpts(user, req, db);
    const row = await verifyRegistration(
      user,
      { response: regResponse("new-cred"), name: "  MacBook Touch ID  " },
      challengeCookie,
      req,
      { verifyRegistration: async () => verifiedRegistration("new-cred", 3) },
      db,
    );
    expect(row.credentialId).toBe("new-cred");
    expect(row.publicKey).toBe(Buffer.from([1, 2, 3]).toString("base64url"));
    expect(row.counter).toBe(3);
    expect(row.transports).toEqual(["internal"]);
    expect(row.name).toBe("MacBook Touch ID");
    const stored = await db.select().from(webauthnCredentials);
    expect(stored).toHaveLength(1);
    expect(stored[0].name).toBe("MacBook Touch ID");
  });

  it("rejects a challenge issued for a different user", async () => {
    const alice = await makeUser("alice");
    const bob = await makeUser("bob");
    const { challengeCookie } = await generateRegistrationOpts(alice, req, db);
    await expect(
      verifyRegistration(
        bob,
        { response: regResponse("cred-x") },
        challengeCookie,
        req,
        { verifyRegistration: async () => verifiedRegistration("cred-x") },
        db,
      ),
    ).rejects.toMatchObject({ code: "challenge_mismatch" });
  });

  it("rejects a tampered or expired challenge cookie", async () => {
    const user = await makeUser();
    const { challengeCookie } = await generateRegistrationOpts(user, req, db);
    const [body, sig] = challengeCookie.split(".");
    const flipped = `${body}.${sig[0] === "a" ? "b" : "a"}${sig.slice(1)}`;
    await expect(
      verifyRegistration(user, { response: regResponse("c") }, flipped, req, {
        verifyRegistration: async () => verifiedRegistration("c"),
      }, db),
    ).rejects.toMatchObject({ code: "challenge_invalid" });
    await expect(
      verifyRegistration(user, { response: regResponse("c") }, challengeCookie, req, {
        verifyRegistration: async () => verifiedRegistration("c"),
        now: Date.now() + 6 * 60 * 1000,
      }, db),
    ).rejects.toMatchObject({ code: "challenge_expired" });
    await expect(
      verifyRegistration(user, { response: regResponse("c") }, undefined, req, {
        verifyRegistration: async () => verifiedRegistration("c"),
      }, db),
    ).rejects.toMatchObject({ code: "challenge_missing" });
  });

  it("refuses to register the same credential twice", async () => {
    const user = await makeUser();
    await makeCredential(user.id, "dup-cred");
    const { challengeCookie } = await generateRegistrationOpts(user, req, db);
    await expect(
      verifyRegistration(user, { response: regResponse("dup-cred") }, challengeCookie, req, {
        verifyRegistration: async () => verifiedRegistration("dup-cred"),
      }, db),
    ).rejects.toMatchObject({ status: 409, code: "credential_exists" });
  });

  it("authenticates a valid assertion and returns the session-owning user", async () => {
    const user = await makeUser();
    await makeCredential(user.id, "cred-1", 2);
    const { options, challengeCookie } = await generateAuthOpts("alice", req, db);
    expect(options.allowCredentials?.[0]?.id).toBe("cred-1");
    expect(options.allowCredentials?.[0]?.type).toBe("public-key");
    const { user: authed } = await verifyAuth(
      { response: authResponse("cred-1") },
      challengeCookie,
      req,
      { verifyAuthentication: async () => verifiedAuth("cred-1", 3) },
      db,
    );
    expect(authed.id).toBe(user.id);

    // The route issues a normal session for that user.
    const token = await createSession(authed.id, db);
    expect((await getSessionUser(token, db))?.username).toBe("alice");

    // Counter + last-used were updated.
    const rows = await db.select().from(webauthnCredentials);
    expect(rows[0].counter).toBe(3);
    expect(rows[0].lastUsedAt).not.toBeNull();
  });

  it("rejects counter regression (replayed or cloned authenticator)", async () => {
    const user = await makeUser();
    await makeCredential(user.id, "cred-1", 5);
    const { challengeCookie } = await generateAuthOpts("alice", req, db);
    for (const badCounter of [4, 5]) {
      await expect(
        verifyAuth({ response: authResponse("cred-1") }, challengeCookie, req, {
          verifyAuthentication: async () => verifiedAuth("cred-1", badCounter),
        }, db),
      ).rejects.toMatchObject({ status: 401, code: "counter_regression", message: expect.stringContaining("passkey") });
    }
  });

  it("fails generically for unknown credential ids and bad signatures", async () => {
    const user = await makeUser();
    await makeCredential(user.id, "cred-1");
    const { challengeCookie } = await generateAuthOpts("alice", req, db);
    // Unknown credential id — same generic message, no existence leak.
    await expect(
      verifyAuth({ response: authResponse("nope") }, challengeCookie, req, {}, db),
    ).rejects.toMatchObject({ status: 401, message: expect.stringContaining("try again") });
    // Verifier says no.
    await expect(
      verifyAuth({ response: authResponse("cred-1") }, challengeCookie, req, {
        verifyAuthentication: async () => ({ verified: false }) as VerifiedAuthenticationResponse,
      }, db),
    ).rejects.toMatchObject({ status: 401 });
    expect(user.username).toBe("alice");
  });

  it("HOME_PASSKEY_STUB accepts any assertion for a stored credential id", async () => {
    const user = await makeUser();
    await makeCredential(user.id, "cred-1", 7);
    process.env.HOME_PASSKEY_STUB = "true";
    const { challengeCookie } = await generateAuthOpts("alice", req, db);
    const { user: authed } = await verifyAuth(
      { response: authResponse("cred-1") },
      challengeCookie,
      req,
      {},
      db,
    );
    expect(authed.id).toBe(user.id);
  });

  it("lists, renames and deletes only the owner's credentials", async () => {
    const alice = await makeUser("alice");
    const bob = await makeUser("bob");
    const mine = await makeCredential(alice.id, "mine");
    const theirs = await makeCredential(bob.id, "theirs");

    const list = await listPasskeys(alice.id, db);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(mine.id);
    expect(list[0].name).toBe("Passkey");
    expect(list[0].lastUsedAt).toBeNull();

    const renamed = await renamePasskey(alice.id, mine.id, "YubiKey", db);
    expect(renamed.name).toBe("YubiKey");

    await expect(deletePasskey(alice.id, theirs.id, db)).rejects.toMatchObject({ status: 404 });
    await expect(renamePasskey(alice.id, theirs.id, "x", db)).rejects.toMatchObject({ status: 404 });
    await deletePasskey(alice.id, mine.id, db);
    expect(await listPasskeys(alice.id, db)).toHaveLength(0);
    expect((await listPasskeys(bob.id, db))[0].name).toBe("Passkey");
  });

  it("ServiceError instances carry the expected status", () => {
    expect(new ServiceError(400, "x", { code: "c" }).toJSON()).toEqual({ error: "x", code: "c" });
  });
});
