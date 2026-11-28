import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type VerifiedAuthenticationResponse,
  type VerifiedRegistrationResponse,
} from "@simplewebauthn/server";
import { getDb, type Db } from "@/lib/db/client";
import { getInstanceSettings } from "@/lib/db/settings";
import { users, webauthnCredentials, type User, type WebauthnCredential } from "@/lib/db/schema";
import { ServiceError } from "@/lib/errors";
import { getSecretKey } from "@/lib/secrets";
import { isSecureRequest } from "./guards";

/**
 * WebAuthn passkeys. rpID and expected origin are taken from the incoming
 * request (no allowlist), so sign-in works on localhost, LAN IPs and tailnet
 * names alike — the browser pins the ceremony to whatever host served the page.
 *
 * The ceremony challenge rides in a short-lived httpOnly cookie
 * (`home_webauthn`): a JSON payload signed with an HMAC keyed on the instance
 * secret, so challenges are stateless and no extra table is needed.
 */

export const WEBAUTHN_COOKIE = "home_webauthn";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_TTL_SEC = Math.floor(CHALLENGE_TTL_MS / 1000);

/** Generic auth failure — never reveals whether the credential id exists. */
export const PASSKEY_AUTH_FAILED = "That passkey didn't work — try again or use your password.";

/** Anything with a `.get()` header lookup: Request, NextRequest, a test stub. */
export type ReqLike = { headers: { get(name: string): string | null } };

function requestHost(req: ReqLike): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost";
  return host.split(",")[0].trim();
}

/** The host portion (no port, no brackets) — WebAuthn's effective domain. */
export function rpIDFromRequest(req: ReqLike): string {
  const host = requestHost(req);
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "").toLowerCase() || "localhost";
  } catch {
    return host.split(":")[0].toLowerCase() || "localhost";
  }
}

/**
 * The origin the browser sees: the Origin header when present (every fetch from
 * the UI carries it), otherwise reconstructed from forwarded proto + host.
 */
export function originFromRequest(req: ReqLike): string {
  const origin = req.headers.get("origin");
  if (origin) return origin;
  const proto = (req.headers.get("x-forwarded-proto") ?? "http").split(",")[0].trim();
  return `${proto}://${requestHost(req)}`;
}

/** Cookie options for the challenge cookie: same lifetime rules as the session cookie. */
export function webauthnCookieOptions(req: Request) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: isSecureRequest(req),
    maxAge: CHALLENGE_TTL_SEC,
  };
}

interface ChallengePayload {
  v: 1;
  kind: "register" | "auth";
  /** base64url challenge issued inside the options. */
  challenge: string;
  /** Registration only: the session user this challenge was issued for. */
  userId?: string;
  /** Epoch ms expiry. */
  exp: number;
}

function signChallenge(payload: ChallengePayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", getSecretKey()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

/**
 * Read + verify the challenge cookie. Throws ServiceError (400) on missing,
 * tampered, wrong-kind or expired challenges — the client restarts the ceremony.
 */
export function readChallengeCookie(
  raw: string | undefined | null,
  kind: ChallengePayload["kind"],
  now = Date.now(),
): ChallengePayload {
  const invalid = (code: string, message = "That sign-in attempt expired. Try again.") =>
    new ServiceError(400, message, { code });
  if (!raw) throw invalid("challenge_missing");
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) throw invalid("challenge_invalid");
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = createHmac("sha256", getSecretKey()).update(body).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw invalid("challenge_invalid");
  let payload: ChallengePayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ChallengePayload;
  } catch {
    throw invalid("challenge_invalid");
  }
  if (payload.v !== 1 || payload.kind !== kind || typeof payload.challenge !== "string" || !payload.challenge) {
    throw invalid("challenge_invalid");
  }
  if (typeof payload.exp !== "number" || payload.exp <= now) {
    throw invalid("challenge_expired", "The passkey prompt timed out. Try again.");
  }
  return payload;
}

/** Test/demo seams: inject verifiers to bypass real crypto; `now` fakes expiry. */
export interface WebauthnDeps {
  verifyRegistration?: (
    opts: Parameters<typeof verifyRegistrationResponse>[0],
  ) => Promise<VerifiedRegistrationResponse>;
  verifyAuthentication?: (
    opts: Parameters<typeof verifyAuthenticationResponse>[0],
  ) => Promise<VerifiedAuthenticationResponse>;
  now?: number;
}

function stubEnabled(): boolean {
  return process.env.HOME_PASSKEY_STUB === "true";
}

function storedTransports(row: WebauthnCredential): AuthenticatorTransportFuture[] | undefined {
  return (row.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined;
}

export interface RegistrationOpts {
  options: PublicKeyCredentialCreationOptionsJSON;
  challengeCookie: string;
}

/** Registration options for a signed-in user, excluding their existing credentials. */
export async function generateRegistrationOpts(
  user: User,
  req: ReqLike,
  db: Db = getDb(),
): Promise<RegistrationOpts> {
  const settings = await getInstanceSettings(db);
  const existing = await db
    .select()
    .from(webauthnCredentials)
    .where(eq(webauthnCredentials.userId, user.id));
  const options = await generateRegistrationOptions({
    rpName: settings.title || "Home",
    rpID: rpIDFromRequest(req),
    userName: user.username,
    userID: new TextEncoder().encode(user.id),
    userDisplayName: user.username,
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: storedTransports(c) })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
  return {
    options,
    challengeCookie: signChallenge({
      v: 1,
      kind: "register",
      challenge: options.challenge,
      userId: user.id,
      exp: Date.now() + CHALLENGE_TTL_MS,
    }),
  };
}

export interface AuthOpts {
  options: PublicKeyCredentialRequestOptionsJSON;
  challengeCookie: string;
}

/**
 * Authentication options. With a username the authenticator is scoped to that
 * user's credentials; without one the list is empty and the browser offers
 * discoverable (resident) credentials for this rpID.
 */
export async function generateAuthOpts(
  username: string | undefined,
  req: ReqLike,
  db: Db = getDb(),
): Promise<AuthOpts> {
  let allowCredentials: { id: string; transports?: AuthenticatorTransportFuture[] }[] | undefined;
  const trimmed = username?.trim();
  if (trimmed) {
    const userRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, trimmed.toLowerCase()))
      .limit(1);
    const uid = userRows[0]?.id;
    if (uid) {
      const creds = await db
        .select()
        .from(webauthnCredentials)
        .where(eq(webauthnCredentials.userId, uid));
      allowCredentials = creds.map((c) => ({ id: c.credentialId, transports: storedTransports(c) }));
    }
  }
  const options = await generateAuthenticationOptions({
    rpID: rpIDFromRequest(req),
    ...(allowCredentials && allowCredentials.length > 0 ? { allowCredentials } : {}),
    userVerification: "preferred",
  });
  return {
    options,
    challengeCookie: signChallenge({
      v: 1,
      kind: "auth",
      challenge: options.challenge,
      exp: Date.now() + CHALLENGE_TTL_MS,
    }),
  };
}

function defaultPasskeyName(count: number): string {
  return count === 0 ? "Passkey" : `Passkey ${count + 1}`;
}

/**
 * Verify a registration response against the challenge cookie and store the
 * credential. `name` is optional — the settings UI prompts for it after success.
 */
export async function verifyRegistration(
  user: User,
  body: { response: RegistrationResponseJSON; name?: string },
  challengeCookie: string | undefined,
  req: ReqLike,
  deps: WebauthnDeps = {},
  db: Db = getDb(),
): Promise<WebauthnCredential> {
  const expected = readChallengeCookie(challengeCookie, "register", deps.now);
  if (expected.userId !== user.id) {
    throw new ServiceError(400, "That passkey prompt wasn't issued for this account. Start again.", {
      code: "challenge_mismatch",
    });
  }

  let credentialId: string;
  let publicKey: string;
  let counter: number;
  let transports: string[] | undefined;

  if (stubEnabled()) {
    // HOME_PASSKEY_STUB (demo/e2e): skip attestation crypto entirely.
    credentialId = body.response.id;
    if (!credentialId) {
      throw new ServiceError(400, "The passkey response was missing a credential id.", {
        code: "registration_failed",
      });
    }
    publicKey = Buffer.from("home-passkey-stub", "utf8").toString("base64url");
    counter = 0;
    transports = body.response.response?.transports;
  } else {
    const verify = deps.verifyRegistration ?? verifyRegistrationResponse;
    let verification: VerifiedRegistrationResponse;
    try {
      verification = await verify({
        response: body.response,
        expectedChallenge: expected.challenge,
        expectedOrigin: originFromRequest(req),
        expectedRPID: rpIDFromRequest(req),
        requireUserVerification: false,
      });
    } catch {
      throw new ServiceError(400, "Couldn't verify that passkey. Try adding it again.", {
        code: "registration_failed",
      });
    }
    if (!verification.verified || !verification.registrationInfo) {
      throw new ServiceError(400, "That passkey couldn't be verified. Try adding it again.", {
        code: "registration_failed",
      });
    }
    const cred = verification.registrationInfo.credential;
    credentialId = cred.id;
    publicKey = Buffer.from(cred.publicKey).toString("base64url");
    counter = cred.counter;
    transports = cred.transports;
  }

  const clash = await db
    .select({ id: webauthnCredentials.id })
    .from(webauthnCredentials)
    .where(eq(webauthnCredentials.credentialId, credentialId))
    .limit(1);
  if (clash.length > 0) {
    throw new ServiceError(409, "That passkey is already registered.", { code: "credential_exists" });
  }

  const existingCount = (
    await db
      .select({ id: webauthnCredentials.id })
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, user.id))
  ).length;

  const row: WebauthnCredential = {
    id: randomUUID(),
    userId: user.id,
    credentialId,
    publicKey,
    counter,
    transports: transports ?? null,
    name: body.name?.trim() || defaultPasskeyName(existingCount),
    createdAt: new Date(),
    lastUsedAt: null,
  };
  await db.insert(webauthnCredentials).values(row);
  return row;
}

/**
 * Verify an authentication response: look up the credential, check the signature
 * and counter, update the stored counter + last-used stamp, and return the user.
 * The caller creates a normal session. All failures collapse to PASSKEY_AUTH_FAILED.
 */
export async function verifyAuth(
  body: { response: AuthenticationResponseJSON },
  challengeCookie: string | undefined,
  req: ReqLike,
  deps: WebauthnDeps = {},
  db: Db = getDb(),
): Promise<{ user: User; credential: WebauthnCredential }> {
  const expected = readChallengeCookie(challengeCookie, "auth", deps.now);

  const credentialId = body.response?.id;
  if (!credentialId) {
    throw new ServiceError(401, PASSKEY_AUTH_FAILED, { code: "passkey_failed" });
  }
  const credRows = await db
    .select()
    .from(webauthnCredentials)
    .where(eq(webauthnCredentials.credentialId, credentialId))
    .limit(1);
  const cred = credRows[0];
  if (!cred) {
    throw new ServiceError(401, PASSKEY_AUTH_FAILED, { code: "passkey_failed" });
  }

  let newCounter: number;
  if (stubEnabled()) {
    newCounter = cred.counter + 1;
  } else {
    const verify = deps.verifyAuthentication ?? verifyAuthenticationResponse;
    let verification: VerifiedAuthenticationResponse;
    try {
      verification = await verify({
        response: body.response,
        expectedChallenge: expected.challenge,
        expectedOrigin: originFromRequest(req),
        expectedRPID: rpIDFromRequest(req),
        requireUserVerification: false,
        credential: {
          id: cred.credentialId,
          publicKey: new Uint8Array(Buffer.from(cred.publicKey, "base64url")),
          counter: cred.counter,
          transports: storedTransports(cred),
        },
      });
    } catch {
      throw new ServiceError(401, PASSKEY_AUTH_FAILED, { code: "passkey_failed" });
    }
    if (!verification.verified) {
      throw new ServiceError(401, PASSKEY_AUTH_FAILED, { code: "passkey_failed" });
    }
    newCounter = verification.authenticationInfo.newCounter;
  }

  // Cloned-authenticator guard: counters only move forward. Authenticators that
  // never count stay at 0, so only enforce once a real count has been seen.
  if (cred.counter > 0 && newCounter <= cred.counter) {
    throw new ServiceError(401, PASSKEY_AUTH_FAILED, { code: "counter_regression" });
  }

  const userRows = await db.select().from(users).where(eq(users.id, cred.userId)).limit(1);
  const user = userRows[0];
  if (!user) {
    throw new ServiceError(401, PASSKEY_AUTH_FAILED, { code: "passkey_failed" });
  }

  const usedAt = new Date();
  await db
    .update(webauthnCredentials)
    .set({ counter: newCounter, lastUsedAt: usedAt })
    .where(eq(webauthnCredentials.id, cred.id));
  return { user, credential: { ...cred, counter: newCounter, lastUsedAt: usedAt } };
}

export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listPasskeys(userId: string, db: Db = getDb()): Promise<PasskeySummary[]> {
  const rows = await db
    .select()
    .from(webauthnCredentials)
    .where(eq(webauthnCredentials.userId, userId))
    .orderBy(asc(webauthnCredentials.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
  }));
}

export async function renamePasskey(
  userId: string,
  id: string,
  name: string,
  db: Db = getDb(),
): Promise<PasskeySummary> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new ServiceError(400, "Give the passkey a name.", { code: "invalid_request", field: "name" });
  }
  if (trimmed.length > 60) {
    throw new ServiceError(400, "Passkey names are limited to 60 characters.", {
      code: "invalid_request",
      field: "name",
    });
  }
  const rows = await db
    .update(webauthnCredentials)
    .set({ name: trimmed })
    .where(and(eq(webauthnCredentials.id, id), eq(webauthnCredentials.userId, userId)))
    .returning();
  const row = rows[0];
  if (!row) throw new ServiceError(404, "Passkey not found", { code: "not_found" });
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  };
}

/** Delete one of the user's own credentials. 404 when the id isn't theirs. */
export async function deletePasskey(userId: string, id: string, db: Db = getDb()): Promise<void> {
  const rows = await db
    .delete(webauthnCredentials)
    .where(and(eq(webauthnCredentials.id, id), eq(webauthnCredentials.userId, userId)))
    .returning({ id: webauthnCredentials.id });
  if (rows.length === 0) {
    throw new ServiceError(404, "Passkey not found", { code: "not_found" });
  }
}
