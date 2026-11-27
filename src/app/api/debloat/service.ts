import { z } from "zod";
import { listAudit, writeAudit } from "@/lib/db/audit";
import type { Db } from "@/lib/db/client";
import type { AuditEntry } from "@/lib/db/schema";
import { executeCleanup } from "@/lib/debloat/execute";
import { DEBLOAT_CATEGORIES, planDebloat, selectFromPlan } from "@/lib/debloat/plan";
import { defaultSocketPath } from "@/lib/docker/real";
import type {
  CleanupResult,
  DebloatCategory,
  DebloatPlan,
  DebloatSelection,
  DockerClient,
} from "@/lib/docker/types";

export const CLEANUP_ACTION = "debloat.cleanup";
export const MAX_IDS_PER_CATEGORY = 500;

const CATEGORY_KEYS = [
  "exitedContainers",
  "danglingImages",
  "unusedImages",
  "orphanedVolumes",
  "buildCache",
] as const satisfies readonly DebloatCategory[];

export const cleanupBodySchema = z.object({
  confirm: z.literal(true, "Confirm the cleanup to continue."),
  selection: z.partialRecord(
    z.enum(CATEGORY_KEYS),
    z
      .array(z.string().min(1).max(512))
      .max(MAX_IDS_PER_CATEGORY, `Select at most ${MAX_IDS_PER_CATEGORY} items per category.`),
  ),
});

export interface CleanupAuditDetails {
  requested: Partial<Record<DebloatCategory, number>>;
  removed: { category: DebloatCategory; id: string; label: string; bytes: number }[];
  failed: { category: DebloatCategory; id: string; label: string; error: string }[];
}

export type RunCleanupOutcome =
  | { ok: true; result: CleanupResult; plan: DebloatPlan; details: CleanupAuditDetails; auditId: string | null }
  | { ok: false; reason: "empty"; plan: DebloatPlan };

/** Response bodies, shared with the client UI. */
export interface CleanupResponse {
  result: CleanupResult;
  plan: DebloatPlan;
  auditId: string | null;
}

export interface CleanupHistoryEntry {
  id: string;
  at: string;
  bytesReclaimed: number;
  removed: number;
  failed: number;
}

export interface HistoryResponse {
  entries: CleanupHistoryEntry[];
}

/**
 * Re-scans, deletes only the intersection of the requested ids with the fresh
 * plan, writes one audit row and returns a follow-up plan.
 */
export async function runCleanup({
  client,
  selection,
  userId,
  db,
}: {
  client: DockerClient;
  selection: DebloatSelection;
  userId: string | null;
  db?: Db;
}): Promise<RunCleanupOutcome> {
  const fresh = planDebloat(await client.diskUsage());
  const items = selectFromPlan(fresh, selection);
  if (items.length === 0) return { ok: false, reason: "empty", plan: fresh };

  const result = await executeCleanup(client, items);
  const requested: CleanupAuditDetails["requested"] = {};
  for (const cat of DEBLOAT_CATEGORIES) {
    const n = new Set(selection[cat] ?? []).size;
    if (n > 0) requested[cat] = n;
  }
  const details: CleanupAuditDetails = {
    requested,
    removed: result.results
      .filter((r) => r.ok)
      .map(({ item }) => ({ category: item.category, id: item.id, label: item.label, bytes: item.bytes })),
    failed: result.results
      .filter((r) => !r.ok)
      .map(({ item, error }) => ({
        category: item.category,
        id: item.id,
        label: item.label,
        error: error ?? "Unknown error",
      })),
  };

  const auditId = await writeAudit(
    { userId, action: CLEANUP_ACTION, target: "docker", details, bytesReclaimed: result.reclaimedBytes },
    db,
  );

  const plan = planDebloat(await client.diskUsage());
  return { ok: true, result, plan, details, auditId };
}

function parseDetails(raw: string | null): Partial<CleanupAuditDetails> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" ? (value as Partial<CleanupAuditDetails>) : {};
  } catch {
    return {};
  }
}

export function toHistoryEntry(row: AuditEntry): CleanupHistoryEntry {
  const details = parseDetails(row.details);
  return {
    id: row.id,
    at: row.at.toISOString(),
    bytesReclaimed: row.bytesReclaimed ?? 0,
    removed: Array.isArray(details.removed) ? details.removed.length : 0,
    failed: Array.isArray(details.failed) ? details.failed.length : 0,
  };
}

export async function listCleanupHistory(db?: Db): Promise<CleanupHistoryEntry[]> {
  const rows = await listAudit({ action: CLEANUP_ACTION, limit: 20 }, db);
  return rows.map(toHistoryEntry);
}

const UNREACHABLE_CODES = new Set([
  "ENOENT",
  "ECONNREFUSED",
  "ECONNRESET",
  "EACCES",
  "EPERM",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
]);

/** True for socket-level failures (as opposed to Docker answering with an error). */
export function isDockerUnreachable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  return typeof code === "string" && UNREACHABLE_CODES.has(code);
}

export function dockerUnreachableMessage(): string {
  return `Docker isn't reachable at ${defaultSocketPath()}. Mount /var/run/docker.sock or set HOME_DEMO_MODE=true.`;
}
