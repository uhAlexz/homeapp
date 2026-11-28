import { createHash, randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { and, desc, eq, inArray } from "drizzle-orm";
import { APP_VERSION } from "@/lib/constants";
import { getDb, type Db } from "@/lib/db/client";
import { backups, deployments, projects, stacks, type Backup, type Project, type Stack } from "@/lib/db/schema";
import { getDocker, type DockerClient } from "@/lib/docker";
import type { ContainerSummary, EphemeralMount } from "@/lib/docker/types";
import { workloadKey } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { notify } from "@/lib/notifications/service";
import { backupConfig, HELPER_BACKUP_MOUNT, toHostPath, type BackupConfig } from "./config";
import { buildTar, type TarEntryInput } from "./tar";
import {
  BACKUP_ERROR_CODES,
  type BackupErrorInfo,
  type BackupManifest,
  type BackupProgress,
  type BackupTrigger,
  type BackupView,
  type RestoreMode,
  type RestoreState,
} from "./types";

/**
 * Backup engine: archives a stack's named volumes (and optionally its managed
 * files) into `<backupDir>/<projectSlug>/<stackSlug>/<ts>-<rand>.tar.gz` with a
 * sibling `<ts>.manifest.json`.
 *
 * Real mode runs a `docker run --rm` helper (alpine) that copies the manifest
 * Home wrote into /staging and tars /staging into the backup target — which
 * also proves Home and the helper see the same folder. Demo mode builds the
 * same layout in-process with `buildTar` + gzip.
 *
 * Jobs go through an in-process queue on globalThis: one job per stack at a
 * time, at most MAX_CONCURRENT overall. `runBackup` resolves when the row is
 * final; live progress is exposed via BackupView.progress / .restore.
 */

const MAX_CONCURRENT = 2;
const HELPER_TIMEOUT_MS = 30 * 60_000;
const PROGRESS_LINES = 8;
const MAX_COLLECTED_FILES = 2000;
const ARCHIVE_SUFFIX = ".tar.gz";
const MANIFEST_SUFFIX = ".manifest.json";
const STAGING = "/staging";
const MISMATCH_MARKER = "HOME_BACKUP_VOLUME_MISMATCH";
const INTERRUPTED_MESSAGE = "Home restarted during this backup. Run it again.";

const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";
const DOCKER_UNREACHABLE_CODES = new Set(["ENOENT", "ECONNREFUSED", "ECONNRESET", "EACCES", "EPERM", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH"]);
const RUNNING_LIKE = new Set(["running", "restarting", "paused"]);

export interface BackupDeps {
  db?: Db;
  docker?: DockerClient;
  /** HOME_DATA_DIR equivalent (managed stack dirs live under <dataDir>/projects). */
  dataDir?: string;
  /** Root folder archives are written to (default <dataDir>/backups). */
  backupDir?: string;
  helperImage?: string;
  helperTimeoutMs?: number;
  now?: () => Date;
}

function cfg(deps: BackupDeps): BackupConfig {
  const c = backupConfig({ dataDir: deps.dataDir, backupDir: deps.backupDir });
  if (deps.helperImage) c.image = deps.helperImage;
  return c;
}

const now = (deps: BackupDeps): Date => deps.now?.() ?? new Date();

// ---------------------------------------------------------------------------
// Queue state
// ---------------------------------------------------------------------------

interface Job {
  stackId: string;
  run: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

interface EngineState {
  queue: Job[];
  busyStacks: Set<string>;
  maxConcurrent: number;
  /** Live BackupProgress per backup id while queued/running. */
  progress: Map<string, BackupProgress>;
  /** Latest restore per backup id (cleared on restart). */
  restores: Map<string, RestoreState>;
}

const g = globalThis as unknown as { __homeBackupEngine?: EngineState };

function state(): EngineState {
  g.__homeBackupEngine ??= {
    queue: [],
    busyStacks: new Set(),
    maxConcurrent: MAX_CONCURRENT,
    progress: new Map(),
    restores: new Map(),
  };
  return g.__homeBackupEngine;
}

/** Test hook: drop queued jobs and live progress (does not touch the DB). */
export function resetBackupEngineForTests(opts: { maxConcurrent?: number } = {}): void {
  g.__homeBackupEngine = {
    queue: [],
    busyStacks: new Set(),
    maxConcurrent: opts.maxConcurrent ?? MAX_CONCURRENT,
    progress: new Map(),
    restores: new Map(),
  };
}

function pump(): void {
  const s = state();
  while (s.busyStacks.size < s.maxConcurrent) {
    const idx = s.queue.findIndex((j) => !s.busyStacks.has(j.stackId));
    if (idx === -1) return;
    const [job] = s.queue.splice(idx, 1);
    s.busyStacks.add(job.stackId);
    job
      .run()
      .then(job.resolve, job.reject)
      .finally(() => {
        s.busyStacks.delete(job.stackId);
        pump();
      });
  }
}

function enqueueJob(stackId: string, run: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    state().queue.push({ stackId, run, resolve, reject });
    pump();
  });
}

/** True while a backup or restore for this stack is queued/running. */
export function isStackBusy(stackId: string): boolean {
  return state().busyStacks.has(stackId);
}

// ---------------------------------------------------------------------------
// Progress + error (de)serialisation
// ---------------------------------------------------------------------------

function pushLine(lines: string[], line: string): string[] {
  lines.push(line);
  if (lines.length > PROGRESS_LINES) lines.splice(0, lines.length - PROGRESS_LINES);
  return lines;
}

function setProgress(id: string, phase: string, line?: string): void {
  const s = state();
  const p = s.progress.get(id) ?? { phase: "", lines: [] as string[], startedAt: new Date().toISOString() };
  p.phase = phase;
  if (line) p.lines = pushLine(p.lines, line);
  s.progress.set(id, p);
}

function setRestoreProgress(id: string, phase: string, line?: string): void {
  const cur = state().restores.get(id);
  if (!cur || !cur.progress) return;
  cur.progress.phase = phase;
  if (line) cur.progress.lines = pushLine(cur.progress.lines, line);
}

export function serializeBackupError(info: BackupErrorInfo): string {
  return JSON.stringify(info);
}

export function parseBackupError(raw: string | null | undefined): BackupErrorInfo | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as BackupErrorInfo;
    if (v && typeof v.message === "string") return v;
  } catch {
    /* plain text */
  }
  return { message: raw };
}

function isDockerUnreachable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  return typeof code === "string" && DOCKER_UNREACHABLE_CODES.has(code);
}

/** Map thrown errors to the {code, message, hint} stored on the row. */
export function toBackupErrorInfo(err: unknown): BackupErrorInfo {
  if (err instanceof ServiceError) {
    return { ...(err.code ? { code: err.code } : {}), message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  }
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOSPC" || code === "EDQUOT") {
      return {
        code: BACKUP_ERROR_CODES.diskFull,
        message: "The backup disk is full.",
        hint: "Free up space or point HOME_BACKUP_DIR elsewhere, then try again.",
      };
    }
    if (isDockerUnreachable(err)) {
      return {
        code: BACKUP_ERROR_CODES.dockerUnreachable,
        message: "Docker isn't reachable.",
        hint: "Check that Docker is running and Home can access its socket (DOCKER_SOCKET).",
      };
    }
    const msg = err.message || "Backup failed.";
    if (/pull access denied|manifest unknown|manifest.*not found|no such image|image .* not found|toomanyrequests|denied/i.test(msg)) {
      return {
        code: BACKUP_ERROR_CODES.imagePullFailed,
        message: `Couldn't pull the helper image: ${msg}`,
        hint: "Pull the helper image manually (docker pull), or set HOME_BACKUP_IMAGE to an image that already exists.",
      };
    }
    return { code: "internal", message: msg };
  }
  return { code: "internal", message: "Backup failed." };
}

/** Wrap a docker call: socket errors → 503 docker_unreachable. */
function dockerCall<T>(p: Promise<T>, fallback: string): Promise<T> {
  return p.catch((err) => {
    if (err instanceof ServiceError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    const unreachable = isDockerUnreachable(err);
    throw new ServiceError(503, unreachable ? "Docker isn't reachable." : `${fallback} ${message}`, {
      code: BACKUP_ERROR_CODES.dockerUnreachable,
      ...(unreachable ? { hint: "Check that Docker is running and Home can access its socket (DOCKER_SOCKET)." } : {}),
    });
  });
}

// ---------------------------------------------------------------------------
// Volume resolution
// ---------------------------------------------------------------------------

export interface ResolvedVolume {
  name: string;
  /** Docker-reported size; -1 when unknown. */
  sizeBytes: number;
  /** Names of the stack's containers mounting it. */
  mountedBy: string[];
}

export interface ResolvedVolumes {
  volumes: ResolvedVolume[];
  /** Stack containers mounting at least one selected volume. */
  users: ContainerSummary[];
}

/**
 * Map the requested selection to real named volumes. "all" = volumes labelled
 * with the stack's compose project plus every volume its containers mount.
 * Unknown names are refused with the known set in the hint.
 */
export async function resolveBackupVolumes(
  stack: Stack,
  selection: string[] | "all",
  docker: DockerClient,
): Promise<ResolvedVolumes> {
  const [df, mine] = await Promise.all([
    dockerCall(docker.diskUsage(), "Couldn't read Docker volumes."),
    dockerCall(docker.listContainers(), "Couldn't list containers.").then((all) =>
      all.filter((c) => workloadKey(c) === stack.composeProject),
    ),
  ]);

  const volumeUsers = new Map<string, ContainerSummary[]>();
  await Promise.all(
    mine.map(async (c) => {
      let mounts;
      try {
        mounts = (await docker.inspectContainer(c.id)).mounts;
      } catch {
        return; // container gone (or inspect failed): it simply doesn't pin a volume
      }
      for (const m of mounts) {
        if (m.type !== "volume" || !m.name) continue;
        const list = volumeUsers.get(m.name) ?? [];
        if (!list.some((x) => x.id === c.id)) list.push(c);
        volumeUsers.set(m.name, list);
      }
    }),
  );

  const dfByName = new Map(df.volumes.map((v) => [v.name, v]));
  let names: string[];
  if (selection === "all") {
    const set = new Set<string>(volumeUsers.keys());
    for (const v of df.volumes) {
      if (v.labels?.[COMPOSE_PROJECT_LABEL] === stack.composeProject) set.add(v.name);
    }
    names = [...set].sort();
  } else {
    const known = new Set<string>([...dfByName.keys(), ...volumeUsers.keys()]);
    const unknown = [...new Set(selection)].filter((n) => !known.has(n));
    if (unknown.length > 0) {
      throw new ServiceError(400, `Unknown ${unknown.length === 1 ? "volume" : "volumes"}: ${unknown.join(", ")}.`, {
        code: "unknown_volume",
        field: "volumes",
        hint:
          known.size > 0
            ? `Known volumes on this host: ${[...known].sort().join(", ")}.`
            : "Docker reports no named volumes on this host.",
      });
    }
    names = [...new Set(selection)];
  }

  const volumes = names.map((name) => {
    const size = dfByName.get(name)?.size;
    return {
      name,
      sizeBytes: typeof size === "number" ? size : -1,
      mountedBy: (volumeUsers.get(name) ?? []).map((c) => c.name).sort(),
    };
  });
  const userIds = new Set(names.flatMap((n) => (volumeUsers.get(n) ?? []).map((c) => c.id)));
  return { volumes, users: mine.filter((c) => userIds.has(c.id)) };
}

// ---------------------------------------------------------------------------
// Paths + manifest
// ---------------------------------------------------------------------------

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Absolute path of an archive below the backup dir, or null when the stored
 * relative path escapes it (or isn't an archive). Guards download/restore.
 */
export function resolveArchivePath(dir: string, rel: string | null | undefined): string | null {
  if (!rel || !rel.endsWith(ARCHIVE_SUFFIX)) return null;
  const abs = path.resolve(dir, rel);
  return isInside(abs, dir) ? abs : null;
}

function manifestRelFor(archiveRel: string): string {
  return archiveRel.slice(0, -ARCHIVE_SUFFIX.length) + MANIFEST_SUFFIX;
}

/** Absolute path of the sibling manifest under the backup dir (traversal-safe). */
export function manifestPathFor(dir: string, archiveRel: string): string | null {
  const abs = path.resolve(dir, manifestRelFor(archiveRel));
  return isInside(abs, dir) ? abs : null;
}

/** The sibling `<ts>.manifest.json`, or null when missing/corrupt. */
export async function readManifest(dir: string, archiveRel: string | null | undefined): Promise<BackupManifest | null> {
  if (!archiveRel || !archiveRel.endsWith(ARCHIVE_SUFFIX)) return null;
  const file = manifestPathFor(dir, archiveRel);
  if (!file) return null;
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as BackupManifest;
    return parsed && parsed.format === "home-backup/1" ? parsed : null;
  } catch {
    return null;
  }
}

/** `<yyyymmdd-hhmmss>-<rand6>` in UTC, e.g. 20260310-040000-a1b2c3. */
function archiveName(at: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getUTCFullYear()}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}-${p(at.getUTCHours())}${p(at.getUTCMinutes())}${p(at.getUTCSeconds())}`;
  return `${stamp}-${randomBytes(3).toString("hex")}${ARCHIVE_SUFFIX}`;
}

/** `<dataDir>/projects/<projectSlug>/<stackSlug>` — the managed stack dir. */
function managedDir(stack: Stack, project: Project, deps: BackupDeps): string {
  const root = deps.dataDir ?? path.resolve(/*turbopackIgnore: true*/ process.env.HOME_DATA_DIR ?? "./data");
  return path.join(root, "projects", project.slug, stack.slug);
}

interface CollectedFiles {
  /** Directory mounted at /staging/files (managed stacks); null → mount `list` one file at a time. */
  dir: string | null;
  /** {abs on host → rel inside the archive} */
  list: { abs: string; rel: string }[];
}

async function walkFiles(dir: string, relBase: string, out: { abs: string; rel: string }[]): Promise<void> {
  if (out.length >= MAX_COLLECTED_FILES) return;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return;
  for (const e of entries) {
    if (out.length >= MAX_COLLECTED_FILES) return;
    const abs = path.join(dir, e.name);
    const rel = `${relBase}/${e.name}`;
    if (e.isDirectory()) await walkFiles(abs, rel, out);
    else if (e.isFile()) out.push({ abs, rel });
  }
}

/**
 * What `files/` in the archive contains: the whole managed dir for managed
 * stacks; the compose file + sibling .env for local stacks; nothing otherwise.
 */
async function collectStackFiles(stack: Stack, project: Project, deps: BackupDeps): Promise<CollectedFiles> {
  if (stack.managed) {
    const dir = managedDir(stack, project, deps);
    const exists = await fs.stat(dir).then((s) => s.isDirectory()).catch(() => false);
    const list: { abs: string; rel: string }[] = [];
    if (exists) await walkFiles(dir, "files", list);
    return { dir: exists ? dir : null, list };
  }
  const list: { abs: string; rel: string }[] = [];
  if (stack.composePath) {
    const abs = path.resolve(stack.composePath);
    if (await fs.stat(abs).then((s) => s.isFile()).catch(() => false)) {
      list.push({ abs, rel: `files/${path.basename(abs)}` });
      const envPath = path.join(path.dirname(abs), ".env");
      if (await fs.stat(envPath).then((s) => s.isFile()).catch(() => false)) {
        list.push({ abs: envPath, rel: "files/.env" });
      }
    }
  }
  return { dir: null, list };
}

async function composeHash(stack: Stack): Promise<string | null> {
  if (!stack.composePath) return null;
  try {
    return createHash("sha256").update(await fs.readFile(stack.composePath)).digest("hex");
  } catch {
    return null;
  }
}

function shellQuote(value: string): string {
  return `"${value.replace(/(["$`\\!])/g, "\\$1")}"`;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export function toBackupView(row: Backup, stackName: string | null = null, manifest: BackupManifest | null = null): BackupView {
  const s = state();
  return {
    id: row.id,
    stackId: row.stackId,
    stackName,
    volumes: row.volumes ?? [],
    includeFiles: manifest?.includeFiles ?? null,
    status: row.status,
    bytes: row.bytes,
    path: row.path,
    trigger: row.trigger,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    durationMs: row.finishedAt ? Math.max(0, row.finishedAt.getTime() - row.startedAt.getTime()) : null,
    error: parseBackupError(row.error),
    progress: s.progress.get(row.id) ?? null,
    restore: s.restores.get(row.id) ?? null,
  };
}

async function getBackupRow(db: Db, id: string): Promise<Backup | null> {
  const rows = await db.select().from(backups).where(eq(backups.id, id)).limit(1);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Backup jobs
// ---------------------------------------------------------------------------

export interface RunBackupInput {
  stack: Stack;
  project: Project;
  volumes: string[] | "all";
  includeFiles: boolean;
  stopContainers: boolean;
  trigger: BackupTrigger;
}

interface PreparedBackup {
  id: string;
  stackId: string;
  startedAt: Date;
  /** Posix-relative path below the backup dir ("<project>/<stack>/<name>.tar.gz"). */
  rel: string;
  manifestRel: string;
  archiveAbs: string;
  manifestAbs: string;
}

async function finishBackup(db: Db, id: string, status: "success" | "failed", patch: Partial<Backup>): Promise<Backup> {
  await db
    .update(backups)
    .set({ status, finishedAt: new Date(), ...patch })
    .where(eq(backups.id, id));
  const row = await getBackupRow(db, id);
  if (row) return row;
  // The stack was deleted mid-run: synthesize the terminal row for waiters.
  return {
    id,
    stackId: "",
    volumes: [],
    status,
    bytes: patch.bytes ?? null,
    path: patch.path ?? null,
    startedAt: new Date(),
    finishedAt: new Date(),
    error: patch.error ?? null,
    trigger: "manual",
  };
}

/** Fire-and-forget event on terminal backup status. Never lets a dead channel break the run. */
async function notifyBackup(
  input: RunBackupInput,
  status: "success" | "failed",
  info: BackupErrorInfo | null,
  db: Db,
): Promise<void> {
  try {
    await notify(
      db,
      status === "success" ? "backup.success" : "backup.failed",
      status === "success" ? `Backed up ${input.stack.name}` : `Backup of ${input.stack.name} failed`,
      {
        body: info?.message ?? null,
        target: `${input.project.slug}/${input.stack.slug}`,
        href: `/projects/${input.project.slug}/backups`,
      },
    );
  } catch (err) {
    console.error("backup notification failed", err);
  }
}

async function failBackup(db: Db, p: PreparedBackup, err: unknown): Promise<void> {
  const info = toBackupErrorInfo(err);
  await fs.rm(p.archiveAbs, { force: true }).catch(() => undefined);
  await fs.rm(p.manifestAbs, { force: true }).catch(() => undefined);
  await finishBackup(db, p.id, "failed", { error: serializeBackupError(info) }).catch((e) =>
    console.error("backup status update failed", e),
  );
}

/** The job body: manifest → (stop) → archive → bytes. Errors land on the row. */
async function executeBackup(p: PreparedBackup, input: RunBackupInput, resolved: ResolvedVolumes, deps: BackupDeps): Promise<void> {
  const db = deps.db ?? getDb();
  const docker = deps.docker ?? getDocker();
  const c = cfg(deps);
  const { stack, project } = input;
  const id = p.id;
  const stopped: ContainerSummary[] = [];

  try {
    setProgress(id, "Preparing");
    const collected = input.includeFiles ? await collectStackFiles(stack, project, deps) : { dir: null, list: [] };
    if (resolved.volumes.length === 0 && collected.list.length === 0 && !collected.dir) {
      throw new ServiceError(400, "There is nothing to back up.", {
        code: "nothing_to_backup",
        hint: "This stack has no named volumes and no files Home manages.",
      });
    }

    if (input.stopContainers) {
      for (const u of resolved.users.filter((x) => RUNNING_LIKE.has(x.state))) {
        setProgress(id, `Stopping ${u.name}`);
        await dockerCall(docker.stop(u.id), `Couldn't stop ${u.name}.`);
        stopped.push(u);
      }
    }

    const manifest: BackupManifest = {
      format: "home-backup/1",
      backupId: id,
      createdAt: p.startedAt.toISOString(),
      homeVersion: APP_VERSION,
      project: { id: project.id, slug: project.slug, name: project.name },
      stack: { id: stack.id, slug: stack.slug, name: stack.name, composeProject: stack.composeProject, source: stack.source },
      composeHash: await composeHash(stack),
      volumes: resolved.volumes.map((v) => ({ name: v.name, sizeBytes: v.sizeBytes, mountedBy: v.mountedBy })),
      includeFiles: input.includeFiles,
      files: collected.list.map((f) => f.rel),
      stoppedContainers: stopped.map((u) => u.name),
    };

    // The manifest goes to the shared backup folder first: the helper copies
    // it into /staging, which proves both sides see the same directory.
    setProgress(id, "Writing manifest");
    await fs.mkdir(path.dirname(p.manifestAbs), { recursive: true });
    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    await fs.writeFile(p.manifestAbs, manifestJson, "utf8");

    try {
      if (docker.mode === "demo") {
        setProgress(id, `Archiving ${resolved.volumes.length} ${resolved.volumes.length === 1 ? "volume" : "volumes"}`);
        const entries: TarEntryInput[] = [{ name: "manifest.json", data: manifestJson }];
        for (const v of resolved.volumes) {
          entries.push({
            name: `volumes/${v.name}/demo-data.txt`,
            data: `# Demo data\n\nDemo mode can't read real volume contents; this file stands in for the data of ${v.name}.\n`,
          });
        }
        for (const f of collected.list) {
          entries.push({ name: f.rel, data: await fs.readFile(f.abs) });
        }
        const gz = gzipSync(buildTar(entries));
        await fs.writeFile(p.archiveAbs, gz);
        setProgress(id, "Archiving", `Wrote ${p.rel} (demo)`);
      } else {
        await archiveViaHelper(p, input, resolved, collected, c, docker, deps, id);
      }
    } finally {
      for (const u of stopped) {
        try {
          setProgress(id, `Starting ${u.name}`);
          await docker.start(u.id);
        } catch (err) {
          console.error(`couldn't restart ${u.name} after backup`, err);
        }
      }
    }

    setProgress(id, "Finishing");
    const stat = await fs.stat(p.archiveAbs);
    await finishBackup(db, id, "success", { bytes: stat.size, error: null });
    void notifyBackup(input, "success", null, db);
  } catch (err) {
    for (const u of stopped) await docker.start(u.id).catch(() => undefined);
    const info = toBackupErrorInfo(err);
    await failBackup(db, p, err);
    void notifyBackup(input, "failed", info, db);
  } finally {
    state().progress.delete(id);
  }
}

async function archiveViaHelper(
  p: PreparedBackup,
  input: RunBackupInput,
  resolved: ResolvedVolumes,
  collected: CollectedFiles,
  c: BackupConfig,
  docker: DockerClient,
  deps: BackupDeps,
  id: string,
): Promise<void> {
  const mounts: EphemeralMount[] = resolved.volumes.map((v) => ({
    source: v.name,
    target: `${STAGING}/volumes/${v.name}`,
    type: "volume",
    readOnly: true,
  }));
  if (input.includeFiles) {
    if (collected.dir) {
      mounts.push({ source: toHostPath(collected.dir), target: `${STAGING}/files`, type: "bind", readOnly: true });
    } else {
      for (const f of collected.list) {
        mounts.push({ source: toHostPath(f.abs), target: `${STAGING}/${f.rel}`, type: "bind", readOnly: true });
      }
    }
  }
  mounts.push({ source: c.target.source, target: HELPER_BACKUP_MOUNT, type: c.target.type });

  const relDir = p.rel.split("/").slice(0, -1).join("/");
  const script = [
    `mkdir -p ${shellQuote(`${HELPER_BACKUP_MOUNT}/${relDir}`)} || exit 2`,
    `cp ${shellQuote(`${HELPER_BACKUP_MOUNT}/${p.manifestRel}`)} ${shellQuote(`${STAGING}/manifest.json`)} || { echo "${MISMATCH_MARKER}"; exit 3; }`,
    `tar -czf ${shellQuote(`${HELPER_BACKUP_MOUNT}/${p.rel}`)} -C ${STAGING} .`,
  ].join("; ");

  setProgress(id, `Running ${c.image}`);
  const res = await dockerCall(
    docker.runEphemeral({ image: c.image, cmd: ["sh", "-c", script], mounts, timeoutMs: deps.helperTimeoutMs ?? HELPER_TIMEOUT_MS }),
    "Couldn't run the backup helper.",
  );

  for (const line of res.output.split("\n").filter((l) => l.trim()).slice(-4)) setProgress(id, "Archiving", line);

  if (res.output.includes(MISMATCH_MARKER) || res.exitCode === 3) {
    throw new ServiceError(500, "The helper container can't see Home's backup folder.", {
      code: BACKUP_ERROR_CODES.backupVolumeMismatch,
      hint: "Set HOME_BACKUP_VOLUME to a Docker volume Home also mounts at HOME_BACKUP_DIR, or to that folder's absolute host path.",
    });
  }
  if (res.exitCode !== 0) {
    const tail = res.output.split("\n").filter((l) => l.trim()).slice(-6).join("\n");
    throw new ServiceError(500, `The backup helper exited with code ${res.exitCode}.`, {
      code: BACKUP_ERROR_CODES.helperFailed,
      ...(tail ? { hint: tail } : {}),
    });
  }
}

/**
 * Queue a backup. Resolves the volume selection up front (unknown names throw
 * 400 before a row exists), inserts the row as queued, and returns it; `done`
 * resolves to the terminal row.
 */
export async function startBackup(input: RunBackupInput, deps: BackupDeps = {}): Promise<{ backup: Backup; done: Promise<Backup> }> {
  const db = deps.db ?? getDb();
  const docker = deps.docker ?? getDocker();
  const resolved = await resolveBackupVolumes(input.stack, input.volumes, docker);
  if (resolved.volumes.length === 0 && !input.includeFiles) {
    throw new ServiceError(400, "There is nothing to back up.", {
      code: "nothing_to_backup",
      hint: "This stack has no named volumes. Turn on \"Include stack files\" or pick a stack with volumes.",
    });
  }
  const row: Backup = {
    id: randomUUID(),
    stackId: input.stack.id,
    volumes: resolved.volumes.map((v) => v.name),
    status: "queued",
    bytes: null,
    path: null,
    startedAt: now(deps),
    finishedAt: null,
    error: null,
    trigger: input.trigger,
  };
  await db.insert(backups).values(row);
  setProgress(row.id, "Queued");

  const done = enqueueJob(input.stack.id, async () => {
    const c = cfg(deps);
    const rel = `${input.project.slug}/${input.stack.slug}/${archiveName(now(deps))}`;
    const prepared: PreparedBackup = {
      id: row.id,
      stackId: input.stack.id,
      startedAt: row.startedAt,
      rel,
      manifestRel: manifestRelFor(rel),
      archiveAbs: path.join(c.dir, ...rel.split("/")),
      manifestAbs: path.join(c.dir, ...manifestRelFor(rel).split("/")),
    };
    await db
      .update(backups)
      .set({ status: "running", path: rel })
      .where(and(eq(backups.id, row.id), eq(backups.status, "queued")));
    await executeBackup(prepared, input, resolved, deps);
  }).then(async () => {
    const final = await getBackupRow(db, row.id);
    if (final) return final;
    return finishBackup(db, row.id, "failed", {
      error: serializeBackupError({ code: "internal", message: "Backup finished without a result." }),
    });
  });
  // Callers may not await `done`; never leave an unhandled rejection behind.
  done.catch(() => undefined);
  return { backup: row, done };
}

/** Queue + await: resolves when the backup row is final. */
export async function runBackup(input: RunBackupInput, deps: BackupDeps = {}): Promise<Backup> {
  return (await startBackup(input, deps)).done;
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

async function executeRestore(backup: Backup, stack: Stack, project: Project, mode: RestoreMode, deps: BackupDeps): Promise<void> {
  const docker = deps.docker ?? getDocker();
  const c = cfg(deps);
  const id = backup.id;
  const stopped: ContainerSummary[] = [];

  const finish = (status: RestoreState["status"], error: BackupErrorInfo | null) => {
    const cur = state().restores.get(id);
    if (!cur) return;
    cur.status = status;
    cur.finishedAt = new Date().toISOString();
    cur.error = error;
    cur.progress = null;
  };

  try {
    setRestoreProgress(id, "Preparing");
    const manifest = await readManifest(c.dir, backup.path);
    const volumeNames = manifest?.volumes.map((v) => v.name) ?? backup.volumes ?? [];

    // Current containers using those volumes (compose project scope).
    let users: ContainerSummary[] = [];
    try {
      users = (await resolveBackupVolumes(stack, volumeNames.length > 0 ? volumeNames : "all", docker)).users;
    } catch {
      users = [];
    }
    const toStop = users.filter((u) => RUNNING_LIKE.has(u.state));

    if (docker.mode === "demo") {
      for (const u of toStop) {
        setRestoreProgress(id, `Stopping ${u.name}`);
        await docker.stop(u.id).catch(() => undefined);
        stopped.push(u);
      }
      setRestoreProgress(id, `Restoring ${volumeNames.length} ${volumeNames.length === 1 ? "volume" : "volumes"}`, `mode: ${mode}`);
      await new Promise((r) => setTimeout(r, 50));
      setRestoreProgress(id, "Restored (demo)");
    } else {
      const abs = resolveArchivePath(c.dir, backup.path);
      if (!abs || !(await fs.stat(/*turbopackIgnore: true*/ abs).then((s) => s.isFile()).catch(() => false))) {
        throw new ServiceError(404, "The archive file is gone.", {
          code: "archive_missing",
          hint: "It may have been deleted outside Home. Delete this backup entry.",
        });
      }
      // files/ mount: only when the archive has files and the stack is managed.
      let filesDir: string | null = null;
      if (manifest?.files.length && stack.managed) {
        const dir = managedDir(stack, project, deps);
        await fs.mkdir(dir, { recursive: true });
        filesDir = dir;
      }
      for (const u of toStop) {
        setRestoreProgress(id, `Stopping ${u.name}`);
        await dockerCall(docker.stop(u.id), `Couldn't stop ${u.name}.`);
        stopped.push(u);
      }
      try {
        const mounts: EphemeralMount[] = volumeNames.map((n) => ({
          source: n,
          target: `${STAGING}/volumes/${n}`,
          type: "volume",
        }));
        if (filesDir) mounts.push({ source: toHostPath(filesDir), target: `${STAGING}/files`, type: "bind" });
        mounts.push({ source: c.target.source, target: HELPER_BACKUP_MOUNT, type: c.target.type, readOnly: true });
        const script =
          mode === "replace"
            ? [
                `for d in ${STAGING}/volumes ${STAGING}/files; do if [ -d "$d" ]; then find "$d" -mindepth 1 -delete; fi; done`,
                `tar -xzf ${shellQuote(`${HELPER_BACKUP_MOUNT}/${backup.path}`)} -C ${STAGING}`,
              ].join("; ")
            : `tar -xzf ${shellQuote(`${HELPER_BACKUP_MOUNT}/${backup.path}`)} -C ${STAGING}`;
        setRestoreProgress(id, `Extracting ${volumeNames.length} ${volumeNames.length === 1 ? "volume" : "volumes"}`);
        const res = await dockerCall(
          docker.runEphemeral({ image: c.image, cmd: ["sh", "-c", script], mounts, timeoutMs: deps.helperTimeoutMs ?? HELPER_TIMEOUT_MS }),
          "Couldn't run the restore helper.",
        );
        for (const line of res.output.split("\n").filter((l) => l.trim()).slice(-4)) setRestoreProgress(id, "Restoring", line);
        if (res.exitCode !== 0) {
          const tail = res.output.split("\n").filter((l) => l.trim()).slice(-6).join("\n");
          throw new ServiceError(500, `The restore helper exited with code ${res.exitCode}.`, {
            code: BACKUP_ERROR_CODES.helperFailed,
            ...(tail ? { hint: tail } : {}),
          });
        }
      } finally {
        for (const u of stopped) {
          try {
            setRestoreProgress(id, `Starting ${u.name}`);
            await docker.start(u.id);
          } catch (err) {
            console.error(`couldn't restart ${u.name} after restore`, err);
          }
        }
      }
    }
    finish("success", null);
  } catch (err) {
    for (const u of stopped) await docker.start(u.id).catch(() => undefined);
    finish("failed", toBackupErrorInfo(err));
  }
}

/**
 * Start a restore of a finished backup. Refuses while a deployment is active
 * for the stack (409 deployment_running) or a restore is already running.
 * `done` resolves to the terminal RestoreState.
 */
export async function startRestore(
  backup: Backup,
  opts: { mode: RestoreMode },
  deps: BackupDeps = {},
): Promise<{ restore: RestoreState; done: Promise<RestoreState> }> {
  const db = deps.db ?? getDb();
  if (backup.status !== "success" || !backup.path) {
    throw new ServiceError(400, "Only a finished backup can be restored.", { code: "not_restorable" });
  }
  if (state().restores.get(backup.id)?.status === "running") {
    throw new ServiceError(409, "A restore of this backup is already running.", { code: BACKUP_ERROR_CODES.busy });
  }
  const active = await db
    .select({ id: deployments.id })
    .from(deployments)
    .where(and(eq(deployments.stackId, backup.stackId), inArray(deployments.status, ["queued", "running"])))
    .limit(1);
  if (active.length > 0) {
    throw new ServiceError(409, "A deployment is running for this stack.", {
      code: BACKUP_ERROR_CODES.deploymentRunning,
      hint: "Wait for the deployment to finish, then restore again.",
    });
  }
  const [stack] = await db.select().from(stacks).where(eq(stacks.id, backup.stackId)).limit(1);
  if (!stack) {
    throw new ServiceError(404, "The stack this backup belongs to was deleted.", { code: "not_found" });
  }
  const [project] = await db.select().from(projects).where(eq(projects.id, stack.projectId)).limit(1);
  if (!project) {
    throw new ServiceError(404, "The project this backup belongs to was deleted.", { code: "not_found" });
  }
  const c = cfg(deps);
  const abs = resolveArchivePath(c.dir, backup.path);
  if (!abs || !(await fs.stat(/*turbopackIgnore: true*/ abs).then((s) => s.isFile()).catch(() => false))) {
    throw new ServiceError(404, "The archive file is gone.", {
      code: "archive_missing",
      hint: "It may have been deleted outside Home. Delete this backup entry.",
    });
  }

  const restore: RestoreState = {
    status: "running",
    mode: opts.mode,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    progress: { phase: "Queued", lines: [], startedAt: new Date().toISOString() },
  };
  state().restores.set(backup.id, restore);

  const done = enqueueJob(stack.id, () => executeRestore(backup, stack, project, opts.mode, deps)).then(
    () => state().restores.get(backup.id) ?? restore,
  );
  done.catch(() => undefined);
  return { restore, done };
}

// ---------------------------------------------------------------------------
// Retention + recovery
// ---------------------------------------------------------------------------

/**
 * Delete archives+rows of a stack's successful backups beyond `keepN`
 * (newest kept). Returns how many were pruned.
 */
export async function pruneBackups(stackId: string, keepN: number, deps: BackupDeps = {}): Promise<number> {
  const db = deps.db ?? getDb();
  if (keepN < 0) return 0;
  const rows = await db
    .select()
    .from(backups)
    .where(and(eq(backups.stackId, stackId), eq(backups.status, "success")))
    .orderBy(desc(backups.startedAt));
  const stale = rows.slice(keepN);
  const c = cfg(deps);
  let n = 0;
  for (const row of stale) {
    const abs = resolveArchivePath(c.dir, row.path);
    const manifest = row.path ? manifestPathFor(c.dir, row.path) : null;
    if (abs) await fs.rm(abs, { force: true }).catch(() => undefined);
    if (manifest) await fs.rm(manifest, { force: true }).catch(() => undefined);
    await db.delete(backups).where(eq(backups.id, row.id));
    n++;
  }
  return n;
}

/**
 * Startup recovery: rows left queued/running by a previous process can never
 * finish, so mark them failed (mirrors recoverInterruptedDeployments).
 */
export async function recoverInterruptedBackups(db: Db = getDb()): Promise<number> {
  const s = state();
  const leftovers = await db.select().from(backups).where(inArray(backups.status, ["queued", "running"]));
  let n = 0;
  for (const row of leftovers) {
    if (s.busyStacks.has(row.stackId)) continue;
    await db
      .update(backups)
      .set({
        status: "failed",
        finishedAt: new Date(),
        error: serializeBackupError({ code: BACKUP_ERROR_CODES.interrupted, message: INTERRUPTED_MESSAGE }),
      })
      .where(and(eq(backups.id, row.id), inArray(backups.status, ["queued", "running"])));
    n++;
  }
  return n;
}
