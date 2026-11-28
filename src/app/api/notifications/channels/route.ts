import { NextResponse, type NextRequest } from "next/server";
import { guard, handleError, isAuthError, NO_STORE, parseBody } from "@/lib/api/http";
import { createChannel, createChannelSchema, listChannels } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

/** { channels: NotificationChannelView[] } — secret URLs/tokens come back as `target` hints only. */
export async function GET(req: NextRequest) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json({ channels: await listChannels() }, { headers: NO_STORE });
  } catch (err) {
    return handleError(err, "Could not load notification channels");
  }
}

/** Body: { kind: "discord"|"webhook", name, url } or { kind: "ntfy", name, baseUrl, topic, token? }. */
export async function POST(req: NextRequest) {
  const auth = await guard(req, { mutating: true });
  if (isAuthError(auth)) return auth;
  const body = await parseBody(req, createChannelSchema);
  if ("response" in body) return body.response;
  try {
    const channel = await createChannel(body.data, { userId: auth.id });
    return NextResponse.json({ channel }, { status: 201 });
  } catch (err) {
    return handleError(err, "Could not save the channel");
  }
}
