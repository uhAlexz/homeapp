import path from "node:path";

/**
 * Where backup archives live.
 *
 * The helper container (alpine) writes archives into the Docker *named volume*
 * HOME_BACKUP_VOLUME (default "home_backups"); the Home container mounts the
 * same volume at HOME_BACKUP_DIR (default `$HOME_DATA_DIR/backups`) so it can
 * list, download and delete them. Using a named volume on both sides avoids
 * host-path translation when Home itself runs in a container.
 *
 * When Home runs directly on the host (dev), set HOME_BACKUP_VOLUME to the
 * absolute host path of HOME_BACKUP_DIR: an absolute path is used as a bind
 * mount instead of a named volume. Every backup verifies both sides see the
 * same folder (a staging file written by Home must be visible to the helper).
 */

export const DEFAULT_BACKUP_VOLUME = "home_backups";
export const DEFAULT_HELPER_IMAGE = "alpine:3.20";
/** Mount point of the backup target inside helper containers. */
export const HELPER_BACKUP_MOUNT = "/backups";
export const STAGING_DIR = ".staging";

export interface BackupTarget {
  type: "volume" | "bind";
  /** Volume name or absolute host path. */
  source: string;
}

export interface BackupConfig {
  /** Absolute folder inside Home where archives appear. */
  dir: string;
  target: BackupTarget;
  image: string;
}

function isAbsoluteHostPath(p: string): boolean {
  return p.startsWith("/") || path.win32.isAbsolute(p);
}

export function parseBackupTarget(raw: string | undefined): BackupTarget {
  const value = (raw ?? "").trim() || DEFAULT_BACKUP_VOLUME;
  return isAbsoluteHostPath(value) ? { type: "bind", source: value } : { type: "volume", source: value };
}

export function backupConfig(opts: { dataDir?: string; backupDir?: string } = {}): BackupConfig {
  const data = path.resolve(/*turbopackIgnore: true*/ opts.dataDir ?? process.env.HOME_DATA_DIR ?? "./data");
  const dir = path.resolve(/*turbopackIgnore: true*/ opts.backupDir ?? process.env.HOME_BACKUP_DIR ?? path.join(data, "backups"));
  return {
    dir,
    target: parseBackupTarget(process.env.HOME_BACKUP_VOLUME),
    image: (process.env.HOME_BACKUP_IMAGE ?? "").trim() || DEFAULT_HELPER_IMAGE,
  };
}

export function describeTarget(t: BackupTarget): string {
  return t.type === "volume" ? `Docker volume ${t.source}` : `host folder ${t.source}`;
}

/**
 * The host path backing HOME_DATA_DIR. When Home itself runs in a container,
 * paths under /data only exist inside that container — helper containers must
 * bind-mount the host path instead. Set HOME_HOST_DATA_DIR to the host-side
 * path of the data dir (defaults to dataDir for direct host/dev installs).
 */
export function hostDataDir(): string {
  const data = process.env.HOME_DATA_DIR ?? "./data";
  return (process.env.HOME_HOST_DATA_DIR ?? "").trim() || data;
}

/** Translate an absolute path inside the data dir to the host-side path for helper mounts. */
export function toHostPath(absPath: string): string {
  const data = path.resolve(/*turbopackIgnore: true*/ process.env.HOME_DATA_DIR ?? "./data");
  const host = path.resolve(/*turbopackIgnore: true*/ hostDataDir());
  if (host === data) return absPath;
  const resolved = path.resolve(/*turbopackIgnore: true*/ absPath);
  if (resolved === data) return host;
  if (resolved.startsWith(data + path.sep)) return path.join(host, resolved.slice(data.length + 1));
  return resolved;
}
