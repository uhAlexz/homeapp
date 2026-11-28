import { randomUUID } from "node:crypto";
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

// ---------------------------------------------------------------------------
// Background cleanup jobs
//
// Deleting images/volumes/cache takes seconds to minutes; the request can't
// hold the UI that long, and a single pass always misses the items a removal
// just orphaned — which is why a second scan kept "finding more". A job runs
// up to MAX_PASSES passes: pass 1 deletes exactly the selected intersection;
// later passes delete only *newly* qualifying items in the categories the
// user cleaned (ids they saw and left unchecked stay untouched). Progress is
// pollable per job id.
// ---------------------------------------------------------------------------

export interface CleanupJob {
  id: string;
  status: "running" | "done" | "error";
  pass: number;
  doneItems: number;
  totalItems: number;
  reclaimedBytes: number;
  error: string | null;
  /** Set when done — same payload the old sync response returned. */
  result: CleanupResult | null;
  plan: DebloatPlan | null;
  auditId: string | null;
  createdAt: number;
}

const MAX_PASSES = 3;
const JOB_TTL_MS = 15 * 60_000;

const cleanupJobs: Map<string, CleanupJob> = ((globalThis as { __homeCleanupJobs?: Map<string, CleanupJob> })
  .__homeCleanupJobs ??= new Map());

function sweepJobs(): void {
  const now = Date.now();
  for (const [id, job] of cleanupJobs) {
    if (now - job.createdAt > JOB_TTL_MS) cleanupJobs.delete(id);
  }
}

export function getCleanupJob(id: string): CleanupJob | null {
  const job = cleanupJobs.get(id);
  if (!job) return null;
  if (Date.now() - job.createdAt > JOB_TTL_MS) {
    cleanupJobs.delete(id);
    return null;
  }
  return job;
}

export function startCleanup({
  client,
  selection,
  userId,
  db,
}: {
  client: DockerClient;
  selection: DebloatSelection;
  userId: string | null;
  db?: Db;
}): CleanupJob {
  sweepJobs();
  const job: CleanupJob = {
    id: randomUUID(),
    status: "running",
    pass: 1,
    doneItems: 0,
    totalItems: 0,
    reclaimedBytes: 0,
    error: null,
    result: null,
    plan: null,
    auditId: null,
    createdAt: Date.now(),
  };
  cleanupJobs.set(job.id, job);
  void runCleanupJob(job, { client, selection, userId, db }).catch((err: unknown) => {
    job.status = "error";
    job.error = err instanceof Error ? err.message : "Cleanup failed";
  });
  return job;
}

const itemKey = (i: { category: string; id: string }) => `${i.category}:${i.id}`;

async function runCleanupJob(
  job: CleanupJob,
  args: { client: DockerClient; selection: DebloatSelection; userId: string | null; db?: Db },
): Promise<void> {
  const { client, selection, userId, db } = args;
  const cleanedCats = new Set(DEBLOAT_CATEGORIES.filter((cat) => (selection[cat]?.length ?? 0) > 0));
  const selectedKeys = new Set<string>();
  const excludedKeys = new Set<string>();
  const removed = new Map<string, { category: DebloatCategory; id: string; label: string; bytes: number }>();
  const failed = new Map<string, { category: DebloatCategory; id: string; label: string; error: string }>();
  const allResults: CleanupResult["results"] = [];

  let plan: DebloatPlan | null = null;
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    job.pass = pass;
    plan = planDebloat(await client.diskUsage());
    let items: ReturnType<typeof selectFromPlan>;
    if (pass === 1) {
      // Anything present now but not selected stays excluded forever — the
      // user saw it and left it off.
      for (const cat of DEBLOAT_CATEGORIES) {
        for (const item of plan.categories[cat].items) {
          const key = itemKey(item);
          if (selection[cat]?.includes(item.id)) selectedKeys.add(key);
          else excludedKeys.add(key);
        }
      }
      items = selectFromPlan(plan, selection);
    } else {
      items = DEBLOAT_CATEGORIES.flatMap((cat) =>
        cleanedCats.has(cat)
          ? plan!.categories[cat].items.filter((i) => !excludedKeys.has(itemKey(i)) && !removed.has(itemKey(i)))
          : [],
      );
    }
    if (items.length === 0) break;

    job.totalItems += items.length;
    const result = await executeCleanup(client, items);
    job.doneItems += result.results.length;
    job.reclaimedBytes += result.reclaimedBytes;
    for (const r of result.results) {
      allResults.push(r);
      const key = itemKey(r.item);
      if (r.ok) {
        removed.set(key, { category: r.item.category, id: r.item.id, label: r.item.label, bytes: r.item.bytes });
        failed.delete(key);
      } else if (!removed.has(key)) {
        failed.set(key, {
          category: r.item.category,
          id: r.item.id,
          label: r.item.label,
          error: r.error ?? "Unknown error",
        });
      }
    }
    // Nothing actually removed this pass → stop cascading.
    if (!result.results.some((r) => r.ok)) break;
  }

  const merged: CleanupResult = {
    results: allResults.filter((r, i, arr) => arr.findIndex((x) => itemKey(x.item) === itemKey(r.item)) === i),
    reclaimedBytes: job.reclaimedBytes,
    failed: failed.size,
  };

  const requested: CleanupAuditDetails["requested"] = {};
  for (const cat of DEBLOAT_CATEGORIES) {
    const n = new Set(selection[cat] ?? []).size;
    if (n > 0) requested[cat] = n;
  }
  const details: CleanupAuditDetails = {
    requested,
    removed: [...removed.values()],
    failed: [...failed.values()],
  };
  job.auditId = await writeAudit(
    { userId, action: CLEANUP_ACTION, target: "docker", details, bytesReclaimed: job.reclaimedBytes },
    db,
  );

  job.plan = planDebloat(await client.diskUsage());
  job.result = merged;
  job.status = "done";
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
