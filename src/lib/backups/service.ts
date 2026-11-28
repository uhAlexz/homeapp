import { promises as fs } from "node:fs";
import path from "node:path";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { backups, schedules, stacks, type Backup } from "@/lib/db/schema";
import { ServiceError } from "@/lib/errors";
import { resolveProject } from "@/lib/stacks/service";
import { backupConfig, describeTarget } from "./config";
import {
  isStackBusy,
  manifestPathFor,
  readManifest,
  resolveArchivePath,
  startBackup,
  startRestore,
  toBackupView,
  type BackupDeps,
} from "./engine";
import {
  BACKUP_ERROR_CODES,
  type BackupScheduleSummary,
  type BackupView,
  type CreateBackupInput,
  type ProjectBackups,
  type RestoreBackupInput,
  type RestoreState,
} from "./types";

/**
 * Backups service for the project page: list (+summary), create (queue a
 * backup), delete (row + archive + manifest), restore (queue a restore) and
 * download path resolution. The heavy lifting lives in ./engine.
 */

export interface BackupServiceDeps extends BackupDeps {
  userId?: string | null;
}

export const createBackupSchema = z.object({
  stackId: z.string().trim().min(1, "Pick a stack.").max(100),
  /** "all" or an explicit list of named volumes; unknown names are refused by the engine. */
  volumes: z
    .union([z.literal("all"), z.array(z.string().trim().min(1).max(200)).min(1, "Pick at least one volume.").max(200)])
    .default("all"),
  includeFiles: z.boolean().default(true),
  stopContainers: z.boolean().default(false),
});

export const restoreBackupSchema = z.object({
  mode: z.enum(["replace", "merge"]).default("replace"),
  /** Must be true — the dialog requires typing the stack name first. */
  confirm: z.literal(true, "Confirm the restore to continue."),
});

export async function getBackupOr404(id: string, db: Db = getDb()): Promise<Backup> {
  const rows = await db.select().from(backups).where(eq(backups.id, id)).limit(1);
  if (!rows[0]) {
    throw new ServiceError(404, "Backup not found.", { code: "not_found", hint: "It may have been deleted. Reload the page." });
  }
  return rows[0];
}

async function stackNameMap(db: Db, ids: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await db.select({ id: stacks.id, name: stacks.name }).from(stacks).where(inArray(stacks.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Backup schedules touching this project (project-scoped or stack-scoped). */
async function backupScheduleSummary(db: Db, projectId: string, stackIds: string[]): Promise<BackupScheduleSummary> {
  const rows = await db
    .select()
    .from(schedules)
    .where(
      stackIds.length > 0
        ? and(eq(schedules.kind, "backup"), or(eq(schedules.projectId, projectId), inArray(schedules.stackId, stackIds)))
        : and(eq(schedules.kind, "backup"), eq(schedules.projectId, projectId)),
    )
    .orderBy(desc(schedules.createdAt));
  const enabled = rows.filter((r) => r.enabled);
  const next = enabled
    .map((r) => r.nextRunAt)
    .filter((d): d is Date => !!d)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  const lastRun = rows
    .map((r) => r.lastRunAt)
    .filter((d): d is Date => !!d)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  const lastStatus = rows.find((r) => r.lastRunAt && lastRun && r.lastRunAt.getTime() === lastRun.getTime())?.lastStatus ?? null;
  return { total: rows.length, enabled: enabled.length, nextRunAt: next?.toISOString() ?? null, lastStatus };
}

/**
 * Everything the Backups tab needs: newest rows first, a summary header, and
 * where archives live (for the storage copy). Manifests are read for the
 * newest ~50 successful rows (enough to fill `includeFiles`).
 */
export async function listProjectBackups(idOrSlug: string, deps: BackupServiceDeps = {}): Promise<ProjectBackups> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(idOrSlug, db);
  const stackRows = await db
    .select({ id: stacks.id, name: stacks.name })
    .from(stacks)
    .where(eq(stacks.projectId, project.id))
    .orderBy(asc(stacks.createdAt));
  const names = new Map(stackRows.map((s) => [s.id, s.name]));
  const stackIds = stackRows.map((s) => s.id);
  const rows =
    stackIds.length > 0
      ? await db.select().from(backups).where(inArray(backups.stackId, stackIds)).orderBy(desc(backups.startedAt)).limit(200)
      : [];
  const c = backupConfig({ dataDir: deps.dataDir, backupDir: deps.backupDir });

  const views: BackupView[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const manifest = i < 50 && row.status === "success" ? await readManifest(c.dir, row.path) : null;
    views.push(toBackupView(row, names.get(row.stackId) ?? null, manifest));
  }

  const success = rows.filter((r) => r.status === "success");
  const failed = rows.filter((r) => r.status === "failed");
  return {
    backups: views,
    summary: {
      count: success.length,
      totalBytes: success.reduce((acc, r) => acc + (r.bytes ?? 0), 0),
      lastSuccessAt: success[0]?.startedAt.toISOString() ?? null,
      lastFailedAt: failed[0]?.startedAt.toISOString() ?? null,
      schedules: await backupScheduleSummary(db, project.id, stackIds),
    },
    storage: { dir: c.dir, target: describeTarget(c.target) },
  };
}

/**
 * Queue a backup for a stack of the project. Resolves the volume selection
 * synchronously (unknown names → 400) and returns the queued view; the row
 * flips running → success/failed as the job proceeds (poll the list).
 */
export async function createBackup(idOrSlug: string, input: CreateBackupInput, deps: BackupServiceDeps = {}): Promise<BackupView> {
  const db = deps.db ?? getDb();
  const project = await resolveProject(idOrSlug, db);
  const [stack] = await db
    .select()
    .from(stacks)
    .where(and(eq(stacks.id, input.stackId), eq(stacks.projectId, project.id)))
    .limit(1);
  if (!stack) {
    throw new ServiceError(400, "That stack doesn't belong to this project.", {
      code: "invalid_stack",
      field: "stackId",
      hint: "Pick one of the project's stacks.",
    });
  }
  const { backup, done } = await startBackup(
    {
      stack,
      project,
      volumes: input.volumes,
      includeFiles: input.includeFiles,
      stopContainers: input.stopContainers,
      trigger: "manual",
    },
    deps,
  );
  void done;
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "backup.create",
      target: `${project.name}/${stack.name}`,
      details: { id: backup.id, volumes: backup.volumes, includeFiles: input.includeFiles, stopContainers: input.stopContainers },
    },
    db,
  );
  return toBackupView(backup, stack.name);
}

/** One backup as BackupView (manifest read for successful archives). */
export async function getBackupView(id: string, deps: BackupServiceDeps = {}): Promise<BackupView> {
  const db = deps.db ?? getDb();
  const row = await getBackupOr404(id, db);
  const names = await stackNameMap(db, [row.stackId]);
  const c = backupConfig({ dataDir: deps.dataDir, backupDir: deps.backupDir });
  const manifest = row.status === "success" ? await readManifest(c.dir, row.path) : null;
  return toBackupView(row, names.get(row.stackId) ?? null, manifest);
}

/** Delete a finished/failed backup: row + archive + sibling manifest (best-effort on files). */
export async function deleteBackup(id: string, deps: BackupServiceDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  const row = await getBackupOr404(id, db);
  if (row.status === "queued" || row.status === "running" || isStackBusy(row.stackId)) {
    throw new ServiceError(409, "This backup is still running.", {
      code: BACKUP_ERROR_CODES.busy,
      hint: "Wait for it to finish, then delete it.",
    });
  }
  const names = await stackNameMap(db, [row.stackId]);
  const c = backupConfig({ dataDir: deps.dataDir, backupDir: deps.backupDir });
  const abs = resolveArchivePath(c.dir, row.path);
  const manifest = row.path ? manifestPathFor(c.dir, row.path) : null;
  if (abs) await fs.rm(abs, { force: true }).catch(() => undefined);
  if (manifest) await fs.rm(manifest, { force: true }).catch(() => undefined);
  await db.delete(backups).where(eq(backups.id, id));
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "backup.delete",
      target: names.get(row.stackId) ?? row.stackId,
      details: { id, path: row.path, bytes: row.bytes },
    },
    db,
  );
}

/**
 * Start a restore. Validates the row + archive (409 deployment_running while a
 * deployment is in flight) and returns the running RestoreState; poll the
 * backup view for completion.
 */
export async function restoreBackup(id: string, input: RestoreBackupInput, deps: BackupServiceDeps = {}): Promise<RestoreState> {
  const db = deps.db ?? getDb();
  const row = await getBackupOr404(id, db);
  const { restore, done } = await startRestore(row, { mode: input.mode }, deps);
  void done;
  const names = await stackNameMap(db, [row.stackId]);
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "backup.restore",
      target: names.get(row.stackId) ?? row.stackId,
      details: { id, mode: input.mode },
    },
    db,
  );
  return restore;
}

/**
 * Absolute archive path + safe download name for GET …/download, or a
 * ServiceError. The stored path is confined to the backup dir
 * (resolveArchivePath) so a tampered row can't escape it.
 */
export async function resolveBackupDownload(
  id: string,
  deps: BackupServiceDeps = {},
): Promise<{ filePath: string; fileName: string; size: number }> {
  const db = deps.db ?? getDb();
  const row = await getBackupOr404(id, db);
  if (row.status !== "success" || !row.path) {
    throw new ServiceError(400, "This backup has no archive to download.", {
      code: "no_archive",
      hint: "Only finished backups can be downloaded.",
    });
  }
  const c = backupConfig({ dataDir: deps.dataDir, backupDir: deps.backupDir });
  const abs = resolveArchivePath(c.dir, row.path);
  const stat = abs ? await fs.stat(abs).catch(() => null) : null;
  if (!abs || !stat?.isFile()) {
    throw new ServiceError(404, "The archive file is gone.", {
      code: "archive_missing",
      hint: "It may have been deleted outside Home. Delete this backup entry.",
    });
  }
  return { filePath: abs, fileName: path.basename(row.path), size: stat.size };
}
