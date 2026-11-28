import { randomUUID } from "node:crypto";
import { asc, desc, eq, inArray, lt, sql, and } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import {
  NOTIFICATION_CHANNEL_KINDS,
  NOTIFICATION_KINDS,
  notificationChannels,
  notificationEvents,
  type NotificationChannel,
  type NotificationChannelKind,
  type NotificationEvent,
  type NotificationKind,
} from "@/lib/db/schema";

export type { NotificationKind };
import { ServiceError } from "@/lib/errors";
import { decryptSecret, encryptSecret, secretHint } from "@/lib/secrets";

/**
 * Notifications: one `notification_events` row per notable event feeds the
 * topbar bell + the settings feed. Enabled `notification_channels` get the
 * event pushed to them (Discord embed, generic webhook JSON POST, ntfy
 * publish). Dispatch is fire-and-forget: engines `void notify(…)` and a dead
 * channel must never break a deployment.
 *
 * Channel secrets (webhook URLs, the ntfy token) are AES-256-GCM encrypted in
 * `config` (`urlEnc` / `tokenEnc`, same envelope as integrations.secret_enc);
 * views only ever expose `secretHint` ("…abcd").
 */

const SEND_TIMEOUT_MS = 15_000;

export interface NotifyDeps {
  db?: Db;
  /** Injectable for tests; defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  userId?: string | null;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface NotificationChannelView {
  id: string;
  kind: NotificationChannelKind;
  name: string;
  /** Where events go: "…abcd" for Discord/webhook URLs, "https://host/topic" for ntfy. */
  target: string;
  /** A secret is stored (the webhook URL, or an ntfy token). */
  hasSecret: boolean;
  enabled: boolean;
  lastStatus: "ok" | "error" | null;
  lastError: string | null;
  createdAt: string;
}

export interface NotificationEventView {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  target: string | null;
  href: string | null;
  read: boolean;
  createdAt: string;
}

export function toEventView(row: NotificationEvent): NotificationEventView {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    target: row.target,
    href: row.href,
    read: row.read,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Channel config (encrypted fields)
// ---------------------------------------------------------------------------

interface ResolvedConfig {
  url: string | null;
  baseUrl: string | null;
  topic: string | null;
  token: string | null;
}

function decryptField(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return decryptSecret(value);
  } catch {
    return null;
  }
}

/** Decrypt the channel's secret-bearing config fields. Returns nulls on key mismatch. */
export function resolveChannelConfig(channel: NotificationChannel): ResolvedConfig {
  const c = channel.config ?? {};
  return {
    url: decryptField(c.urlEnc),
    baseUrl: c.baseUrl ?? null,
    topic: c.topic ?? null,
    token: decryptField(c.tokenEnc),
  };
}

/** Human target for the channel: ntfy `baseUrl/topic`; secret URLs collapse to a hint. */
export function channelTarget(channel: NotificationChannel): string {
  const c = channel.config ?? {};
  if (channel.kind === "ntfy") {
    const base = (c.baseUrl ?? "").replace(/\/+$/, "");
    return base && c.topic ? `${base}/${c.topic}` : c.topic ?? "";
  }
  const url = decryptField(c.urlEnc);
  if (url) return secretHint(url);
  return c.urlEnc ? "(undecryptable)" : "";
}

export function toChannelView(row: NotificationChannel): NotificationChannelView {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    target: channelTarget(row),
    hasSecret: !!row.config?.tokenEnc || !!row.config?.urlEnc,
    enabled: row.enabled,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const channelName = z.string().trim().min(1, "Name is required.").max(60);
const httpUrl = (label: string) =>
  z
    .string()
    .trim()
    .max(2000)
    .refine((v) => /^https?:\/\/.+/i.test(v), `${label} must be an http(s) URL.`);

const ntfyFields = {
  baseUrl: httpUrl("Server URL").describe("ntfy server, e.g. https://ntfy.sh"),
  topic: z
    .string()
    .trim()
    .min(1, "Topic is required.")
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/, "Topics use letters, numbers, dashes and underscores."),
  token: z.string().trim().max(500).optional(),
};

export const createChannelSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("discord"),
    name: channelName,
    url: httpUrl("Webhook URL"),
  }),
  z.object({
    kind: z.literal("webhook"),
    name: channelName,
    url: httpUrl("Webhook URL"),
  }),
  z.object({
    kind: z.literal("ntfy"),
    name: channelName,
    ...ntfyFields,
  }),
]);
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const updateChannelSchema = z.object({
  name: channelName.optional(),
  enabled: z.boolean().optional(),
  /** discord/webhook: replace the destination URL. */
  url: httpUrl("Webhook URL").optional(),
  /** ntfy fields. */
  baseUrl: httpUrl("Server URL").optional(),
  topic: ntfyFields.topic.optional(),
  /** ntfy only: set a token; "" clears it. */
  token: z.string().trim().max(500).nullish(),
});
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

// ---------------------------------------------------------------------------
// Channel CRUD
// ---------------------------------------------------------------------------

export async function listChannels(db: Db = getDb()): Promise<NotificationChannelView[]> {
  const rows = await db.select().from(notificationChannels).orderBy(asc(notificationChannels.createdAt));
  return rows.map(toChannelView);
}

async function getChannelOr404(db: Db, id: string): Promise<NotificationChannel> {
  const rows = await db.select().from(notificationChannels).where(eq(notificationChannels.id, id)).limit(1);
  if (!rows[0]) throw new ServiceError(404, "Channel not found.", { code: "not_found" });
  return rows[0];
}

function configForCreate(input: CreateChannelInput): Record<string, string> {
  if (input.kind === "ntfy") {
    return {
      baseUrl: input.baseUrl.replace(/\/+$/, ""),
      topic: input.topic,
      ...(input.token ? { tokenEnc: encryptSecret(input.token) } : {}),
    };
  }
  return { urlEnc: encryptSecret(input.url) };
}

export async function createChannel(
  input: CreateChannelInput,
  deps: NotifyDeps = {},
): Promise<NotificationChannelView> {
  input = createChannelSchema.parse(input);
  const db = deps.db ?? getDb();
  const row: NotificationChannel = {
    id: randomUUID(),
    kind: input.kind,
    name: input.name,
    config: configForCreate(input),
    enabled: true,
    lastStatus: null,
    lastError: null,
    createdAt: new Date(),
  };
  await db.insert(notificationChannels).values(row);
  await writeAudit(
    { userId: deps.userId ?? null, action: "notification.channel.create", target: row.name, details: { id: row.id, kind: row.kind } },
    db,
  );
  return toChannelView(row);
}

export async function updateChannel(
  id: string,
  patch: UpdateChannelInput,
  deps: NotifyDeps = {},
): Promise<NotificationChannelView> {
  patch = updateChannelSchema.parse(patch);
  const db = deps.db ?? getDb();
  const row = await getChannelOr404(db, id);
  const set: Partial<NotificationChannel> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.enabled !== undefined) set.enabled = patch.enabled;

  const config = { ...(row.config ?? {}) };
  let configChanged = false;
  if (patch.url !== undefined) {
    if (row.kind === "ntfy") throw new ServiceError(400, "ntfy channels use baseUrl/topic, not url.", { code: "invalid_field", field: "url" });
    config.urlEnc = encryptSecret(patch.url);
    configChanged = true;
  }
  if (patch.baseUrl !== undefined) {
    if (row.kind !== "ntfy") throw new ServiceError(400, "Only ntfy channels have a server URL.", { code: "invalid_field", field: "baseUrl" });
    config.baseUrl = patch.baseUrl.replace(/\/+$/, "");
    configChanged = true;
  }
  if (patch.topic !== undefined) {
    if (row.kind !== "ntfy") throw new ServiceError(400, "Only ntfy channels have a topic.", { code: "invalid_field", field: "topic" });
    config.topic = patch.topic;
    configChanged = true;
  }
  if (patch.token !== undefined && patch.token !== null) {
    if (row.kind !== "ntfy") throw new ServiceError(400, "Only ntfy channels take a token.", { code: "invalid_field", field: "token" });
    if (patch.token === "") delete config.tokenEnc;
    else config.tokenEnc = encryptSecret(patch.token);
    configChanged = true;
  }
  if (configChanged) set.config = config;

  if (Object.keys(set).length === 0) return toChannelView(row);
  await db.update(notificationChannels).set(set).where(eq(notificationChannels.id, id));
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "notification.channel.update",
      target: set.name ?? row.name,
      details: { id, fields: Object.keys(patch).filter((k) => k !== "token" && k !== "url") },
    },
    db,
  );
  return toChannelView({ ...row, ...set, config });
}

export async function deleteChannel(id: string, deps: NotifyDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  const row = await getChannelOr404(db, id);
  await db.delete(notificationChannels).where(eq(notificationChannels.id, id));
  await writeAudit(
    { userId: deps.userId ?? null, action: "notification.channel.delete", target: row.name, details: { id, kind: row.kind } },
    db,
  );
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** Failure kinds render red in Discord embeds; everything else is green. */
const FAILURE_KINDS = new Set<NotificationKind>([
  "deployment.failed",
  "backup.failed",
  "schedule.failed",
  "domain.error",
]);

function embedColor(kind: NotificationKind): number {
  return FAILURE_KINDS.has(kind) ? 0xef4444 : 0x22c55e;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function post(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<void> {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`The server responded ${res.status}.`);
}

function requireSecret(value: string | null, what: string): string {
  if (!value) throw new Error(`The saved ${what} can't be decrypted (the secret key changed). Save it again.`);
  return value;
}

async function sendToChannel(
  channel: NotificationChannel,
  event: Pick<NotificationEvent, "kind" | "title" | "body" | "target" | "createdAt">,
  deps: NotifyDeps,
): Promise<void> {
  const f = deps.fetch ?? fetch;
  const config = resolveChannelConfig(channel);
  switch (channel.kind) {
    case "discord": {
      const url = requireSecret(config.url, "webhook URL");
      await post(f, url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          embeds: [
            {
              title: event.title,
              description: event.body ?? "",
              color: embedColor(event.kind),
            },
          ],
        }),
      });
      return;
    }
    case "webhook": {
      const url = requireSecret(config.url, "webhook URL");
      await post(f, url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: event.kind,
          title: event.title,
          body: event.body,
          target: event.target,
          at: event.createdAt.toISOString(),
        }),
      });
      return;
    }
    case "ntfy": {
      const base = config.baseUrl;
      const topic = config.topic;
      if (!base || !topic) throw new Error("The ntfy channel is missing its server or topic.");
      const headers: Record<string, string> = { Title: event.title };
      if (config.token) headers.Authorization = `Bearer ${config.token}`;
      await post(f, `${base}/${encodeURIComponent(topic)}`, {
        method: "POST",
        headers,
        body: event.body ?? event.title,
      });
      return;
    }
  }
}

async function markChannel(db: Db, id: string, ok: boolean, error: string | null): Promise<void> {
  await db
    .update(notificationChannels)
    .set({ lastStatus: ok ? "ok" : "error", lastError: ok ? null : error })
    .where(eq(notificationChannels.id, id))
    .catch((err) => console.error("notification channel status update failed", err));
}

/** Send one event to every enabled channel; per-channel failures land on its row. */
async function dispatchEvent(db: Db, event: NotificationEvent, deps: NotifyDeps): Promise<void> {
  const channels = await db
    .select()
    .from(notificationChannels)
    .where(eq(notificationChannels.enabled, true))
    .catch(() => [] as NotificationChannel[]);
  for (const channel of channels) {
    try {
      await sendToChannel(channel, event, deps);
      await markChannel(db, channel.id, true, null);
    } catch (err) {
      await markChannel(db, channel.id, false, messageOf(err));
    }
  }
  await db
    .update(notificationEvents)
    .set({ dispatched: true })
    .where(eq(notificationEvents.id, event.id))
    .catch((err) => console.error("notification event update failed", err));
}

/**
 * Record an event and dispatch it to the enabled channels. Await = the row is
 * inserted; the returned `dispatched` promise settles after the channels were
 * tried (callers may ignore it — engines notify fire-and-forget).
 */
export async function notify(
  db: Db,
  kind: NotificationKind,
  title: string,
  opts: { body?: string | null; target?: string | null; href?: string | null } = {},
  deps: NotifyDeps = {},
): Promise<{ event: NotificationEvent; dispatched: Promise<void> }> {
  const event: NotificationEvent = {
    id: randomUUID(),
    kind,
    title: title.slice(0, 500),
    body: opts.body ?? null,
    target: opts.target ?? null,
    href: opts.href ?? null,
    read: false,
    dispatched: false,
    createdAt: new Date(),
  };
  await db.insert(notificationEvents).values(event);
  const dispatched = dispatchEvent(db, event, deps).catch((err) =>
    console.error("notification dispatch failed", err),
  );
  return { event, dispatched };
}

/** Test button: send a sample event through one channel; failures become a 502. */
export async function sendChannelTest(id: string, deps: NotifyDeps = {}): Promise<NotificationChannelView> {
  const db = deps.db ?? getDb();
  const channel = await getChannelOr404(db, id);
  const probe = {
    kind: "info" as const,
    title: "Test notification",
    body: `This is a test from Home for the channel "${channel.name}".`,
    target: channel.name,
    createdAt: new Date(),
  };
  try {
    await sendToChannel(channel, probe, deps);
  } catch (err) {
    const msg = messageOf(err);
    await markChannel(db, channel.id, false, msg);
    throw new ServiceError(502, `The test notification couldn't be delivered: ${msg}`, {
      code: "send_failed",
      hint: "Check the channel's URL and credentials, then try again.",
    });
  }
  await markChannel(db, channel.id, true, null);
  return toChannelView({ ...channel, lastStatus: "ok", lastError: null });
}

// ---------------------------------------------------------------------------
// Event feed
// ---------------------------------------------------------------------------

export interface ListEventsOpts {
  limit?: number;
  /** ISO timestamp / ms cursor: only events strictly older than this. */
  before?: string | number | Date;
}

export async function listEvents(opts: ListEventsOpts = {}, db: Db = getDb()): Promise<NotificationEventView[]> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const conds = opts.before !== undefined ? [lt(notificationEvents.createdAt, new Date(opts.before))] : [];
  const rows = await db
    .select()
    .from(notificationEvents)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(notificationEvents.createdAt))
    .limit(limit);
  return rows.map(toEventView);
}

export async function unreadCount(db: Db = getDb()): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)` })
    .from(notificationEvents)
    .where(eq(notificationEvents.read, false));
  return Number(rows[0]?.n ?? 0);
}

/** Mark events read: `{ ids }` for a selection, `{ all: true }` for everything unread. */
export async function markRead(input: { ids?: string[]; all?: boolean }, db: Db = getDb()): Promise<number> {
  if (input.all === true) {
    const res = db.update(notificationEvents).set({ read: true }).where(eq(notificationEvents.read, false)).run();
    return Number(res.changes ?? 0);
  }
  const ids = [...new Set(input.ids ?? [])].slice(0, 500);
  if (ids.length === 0) return 0;
  const res = db.update(notificationEvents).set({ read: true }).where(inArray(notificationEvents.id, ids)).run();
  return Number(res.changes ?? 0);
}

/** For UI copy + the bell: which icon each kind maps to (semantic names from components/icons). */
export const EVENT_ICON: Record<NotificationKind, string> = {
  "deployment.success": "layers",
  "deployment.failed": "layers",
  "backup.success": "volume",
  "backup.failed": "volume",
  "schedule.failed": "clock",
  "domain.error": "network",
  "update.available": "download",
  info: "info",
};

export const KIND_LABEL: Record<NotificationKind, string> = {
  "deployment.success": "Deployment",
  "deployment.failed": "Deployment failed",
  "backup.success": "Backup",
  "backup.failed": "Backup failed",
  "schedule.failed": "Schedule failed",
  "domain.error": "Domain",
  "update.available": "Update available",
  info: "Info",
};

export { NOTIFICATION_CHANNEL_KINDS, NOTIFICATION_KINDS };
export const markReadSchema = z
  .object({
    ids: z.array(z.string().max(100)).max(500).optional(),
    all: z.literal(true).optional(),
  })
  .refine((v) => v.all === true || (v.ids !== undefined && v.ids.length > 0), {
    message: 'Pass { ids: [...] } or { all: true }.',
  });
