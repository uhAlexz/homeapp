import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { getDb, type Db } from "./client";
import { auditLog, type AuditEntry } from "./schema";

export interface AuditInput {
  userId?: string | null;
  action: string;
  target?: string | null;
  details?: unknown;
  bytesReclaimed?: number | null;
}

export async function writeAudit(
  input: AuditInput,
  db: Db = getDb(),
): Promise<string | null> {
  const id = randomUUID();
  try {
    await db.insert(auditLog).values({
      id,
      at: new Date(),
      userId: input.userId ?? null,
      action: input.action,
      target: input.target ?? null,
      details:
        input.details === undefined ? null : JSON.stringify(input.details),
      bytesReclaimed: input.bytesReclaimed ?? null,
    });
    return id;
  } catch (err) {
    // Auditing must never break the request that triggered it.
    console.error("audit write failed", err);
    return null;
  }
}

export async function listAudit(
  opts: { limit?: number; action?: string } = {},
  db: Db = getDb(),
): Promise<AuditEntry[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const base = db.select().from(auditLog);
  const rows = opts.action
    ? await base.where(eq(auditLog.action, opts.action)).orderBy(desc(auditLog.at)).limit(limit)
    : await base.orderBy(desc(auditLog.at)).limit(limit);
  return rows;
}
