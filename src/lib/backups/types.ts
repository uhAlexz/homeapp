/**
 * Client-safe backup shapes shared by the API routes and the Backups tab.
 * No server imports here.
 */

export type BackupStatus = "queued" | "running" | "success" | "failed";
export type BackupTrigger = "manual" | "schedule";
export type RestoreMode = "replace" | "merge";

export interface BackupErrorInfo {
  code?: string;
  message: string;
  hint?: string;
}

/** Progress of an in-flight backup or restore (in memory; null once finished). */
export interface BackupProgress {
  /** Short phase label, e.g. "Pulling alpine:3.20", "Stopping containers", "Archiving 2 volumes". */
  phase: string;
  /** Last few output lines from the helper container. */
  lines: string[];
  startedAt: string;
}

export interface RestoreState {
  status: "running" | "success" | "failed";
  mode: RestoreMode;
  startedAt: string;
  finishedAt: string | null;
  error: BackupErrorInfo | null;
  progress: BackupProgress | null;
}

export interface BackupView {
  id: string;
  stackId: string;
  stackName: string | null;
  volumes: string[];
  /** Read from the manifest next to the archive; null when unknown (older/failed backups). */
  includeFiles: boolean | null;
  status: BackupStatus;
  /** Archive size in bytes (compressed); null until finished. */
  bytes: number | null;
  /** Path relative to HOME_BACKUP_DIR, e.g. "media/main/20260310-040000-123.tar.gz". */
  path: string | null;
  trigger: BackupTrigger;
  /** ISO timestamps. */
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: BackupErrorInfo | null;
  /** Live progress while queued/running in this process. */
  progress: BackupProgress | null;
  /** Latest restore of this backup started in this process (cleared on restart). */
  restore: RestoreState | null;
}

export interface BackupScheduleSummary {
  total: number;
  enabled: number;
  /** Earliest next run among enabled backup schedules (ISO). */
  nextRunAt: string | null;
  lastStatus: string | null;
}

export interface ProjectBackups {
  backups: BackupView[];
  summary: {
    count: number;
    totalBytes: number;
    lastSuccessAt: string | null;
    lastFailedAt: string | null;
    schedules: BackupScheduleSummary;
  };
  /** Where archives live, for the UI copy. */
  storage: { dir: string; target: string };
}

/** Body of POST /api/projects/[id]/backups. */
export interface CreateBackupInput {
  stackId: string;
  volumes: string[] | "all";
  includeFiles: boolean;
  stopContainers: boolean;
}

/** Body of POST /api/backups/[id]/restore. */
export interface RestoreBackupInput {
  mode: RestoreMode;
  confirm: true;
}

/** manifest.json at the root of every archive (and `<ts>.manifest.json` next to it). */
export interface BackupManifest {
  format: "home-backup/1";
  backupId: string;
  createdAt: string;
  homeVersion: string;
  project: { id: string; slug: string; name: string };
  stack: { id: string; slug: string; name: string; composeProject: string; source: string };
  /** sha256 of the compose file at backup time; null when there is none. */
  composeHash: string | null;
  volumes: { name: string; sizeBytes: number; mountedBy: string[] }[];
  includeFiles: boolean;
  /** Paths inside `files/` (compose file, .env, files/…). */
  files: string[];
  stoppedContainers: string[];
}

export const BACKUP_ERROR_CODES = {
  dockerUnreachable: "docker_unreachable",
  imagePullFailed: "image_pull_failed",
  diskFull: "disk_full",
  volumeInUse: "volume_in_use",
  backupVolumeMismatch: "backup_volume_mismatch",
  helperFailed: "helper_failed",
  deploymentRunning: "deployment_running",
  busy: "backup_busy",
  interrupted: "interrupted",
} as const;
