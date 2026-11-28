import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, handleError, isAuthError, parseBody } from "@/lib/api/http";
import { deletePasskey, listPasskeys, renamePasskey } from "@/lib/auth/webauthn";
import { writeAudit } from "@/lib/db/audit";

export const dynamic = "force-dynamic";

/** List the signed-in user's passkeys (names + timestamps only — never key material). */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    const passkeys = await listPasskeys(auth.id);
    return NextResponse.json({ passkeys });
  } catch (err) {
    return handleError(err, "Couldn't load passkeys");
  }
}

const patchSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1, "Give the passkey a name.").max(60),
});

/** Rename a passkey (also used by the post-registration name prompt). */
export async function PATCH(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, patchSchema);
  if ("response" in body) return body.response;
  try {
    const passkey = await renamePasskey(auth.id, body.data.id, body.data.name);
    await writeAudit({ userId: auth.id, action: "auth.passkey_renamed", target: passkey.name });
    return NextResponse.json({ passkey });
  } catch (err) {
    return handleError(err, "Couldn't rename that passkey");
  }
}

const deleteSchema = z.object({ id: z.string().min(1).max(64) });

export async function DELETE(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, deleteSchema);
  if ("response" in body) return body.response;
  try {
    await deletePasskey(auth.id, body.data.id);
    await writeAudit({ userId: auth.id, action: "auth.passkey_removed", target: body.data.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleError(err, "Couldn't remove that passkey");
  }
}
