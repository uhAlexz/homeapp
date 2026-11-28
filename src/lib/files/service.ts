import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { backupConfig, DEFAULT_HELPER_IMAGE, STAGING_DIR } from "@/lib/backups/config";
import { parseCompose } from "@/lib/compose/parse";
import { dataDir, getDb, type Db } from "@/lib/db/client";
import { projects, stacks, type Project, type Stack } from "@/lib/db/schema";
import { getDocker, type DockerClient } from "@/lib/docker";
import type { EphemeralMount, EphemeralRunSpec } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { managedStackDir } from "@/lib/stacks/service";

/**
 * Generic file manager backend (Phase 5 "Files API").
 *
 * One contract, three backends:
 * - Managed stacks (inline/template/git) — plain fs under
 *   `HOME_DATA_DIR/projects/<project>/<stack>` (managedStackDir). The path is
 *   resolved with `path.resolve` and must stay under the root.
 * - `local` stacks — the folder containing the user's compose file, browsed
 *   through an ephemeral alpine helper (`docker run --rm` with the folder
 *   bind-mounted at /mnt), so it also works when Home itself runs in a
 *   container.
 * - Named volumes (`volume=<name>`) — the volume mounted at /mnt in the same
 *   helper.
 *
 * Helper ops: `ls` via per-entry `stat` (busybox ls has no --time-style),
 * `cat` via `dd` chunks piped through `base64` (helper output is bounded at
 * 128 KB), writes staged through the backup target folder then `cp` (no size
 * limit, no stdin needed), `mkdir -p`, `rmdir`/`rm -rf`, `rm -f`.
 *
 * Demo mode: managed stacks still use the real fs; volume/local targets are
 * served from a small in-memory fixture tree (the mock docker fs is fake).
 */

export const MAX_READ_BYTES = 256 * 1024;
/** PUT /api/files/write body cap (text editor saves). */
export const MAX_WRITE_BYTES = 1_000_000;
/** Per-file upload cap. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 20;

const HELPER_MOUNT = "/mnt";
const STAGING_MOUNT = "/staging";
const HELPER_LIST_LIMIT = 1500;
/** Raw bytes per read chunk; base64 inflates ~4/3 → ~120 KB < the 128 KB helper output cap. */
const HELPER_READ_CHUNK = 90 * 1024;
const HELPER_TIMEOUT_MS = 2 * 60_000;

export const FILES_ERROR_CODES = {
  invalidPath: "invalid_path",
  invalidName: "invalid_name",
  notFound: "not_found",
  notADirectory: "not_a_directory",
  isDirectory: "is_directory",
  notEmpty: "not_empty",
  exists: "exists",
  tooLarge: "too_large",
  noFiles: "no_files",
  helperFailed: "helper_failed",
  dockerUnreachable: "docker_unreachable",
} as const;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const oneTarget = (o: { stack?: string; volume?: string }) => (o.stack ? 1 : 0) + (o.volume ? 1 : 0) === 1;

/** Exactly one of `stack` (stack id) or `volume` (volume name). */
export const filesTargetSchema = z
  .object({
    stack: z.string().min(1).optional(),
    volume: z.string().min(1).optional(),
  })
  .refine(oneTarget, { message: "Provide exactly one of stack or volume." });

export type FileTargetSelector = z.infer<typeof filesTargetSchema>;

export const writeFileSchema = z
  .object({
    stack: z.string().min(1).optional(),
    volume: z.string().min(1).optional(),
    path: z.string().max(2000),
    content: z.string(),
  })
  .refine(oneTarget, { message: "Provide exactly one of stack or volume.", path: ["stack"] });

export const mkdirSchema = z
  .object({
    stack: z.string().min(1).optional(),
    volume: z.string().min(1).optional(),
    path: z.string().max(2000),
    name: z.string().min(1).max(255),
  })
  .refine(oneTarget, { message: "Provide exactly one of stack or volume.", path: ["stack"] });

export const deleteFileSchema = z
  .object({
    stack: z.string().min(1).optional(),
    volume: z.string().min(1).optional(),
    path: z.string().max(2000),
    recursive: z.boolean().optional(),
  })
  .refine(oneTarget, { message: "Provide exactly one of stack or volume.", path: ["stack"] });

function invalidPath(message = "That path isn't allowed."): ServiceError {
  return new ServiceError(400, message, { code: FILES_ERROR_CODES.invalidPath, field: "path" });
}

/**
 * Normalize a target-relative path to a clean posix relative path ("" = root).
 * Backslashes count as separators (Windows-safe). Rejects absolute paths
 * ("/etc", "C:\\x"), any ".." segment ("..", "../..", "a/../../b") and NUL.
 */
export function normalizeRelPath(raw: string | null | undefined, field = "path"): string {
  const value = (raw ?? "").trim();
  const bad = (message: string) =>
    new ServiceError(400, message, { code: FILES_ERROR_CODES.invalidPath, field });
  if (value === "" || value === "." || value === "/") return "";
  if (value.includes("\0")) throw bad("Paths can't contain NUL bytes.");
  const rel = value.replace(/\\/g, "/");
  if (rel.startsWith("/") || rel.startsWith("~") || path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel)) {
    throw bad("Absolute paths aren't allowed. Browse from the target root instead.");
  }
  const out: string[] = [];
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") throw bad("Paths can't contain '..'.");
    out.push(seg);
  }
  return out.join("/");
}

/** A single path segment for new entries: no separators, ".", ".." or NUL. */
export function normalizeEntryName(raw: string | null | undefined, field = "name"): string {
  const name = (raw ?? "").trim();
  if (
    name === "" ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    throw new ServiceError(400, "That's not a valid name.", { code: FILES_ERROR_CODES.invalidName, field });
  }
  return name;
}

const joinRel = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
const parentRel = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

// ---------------------------------------------------------------------------
// Target resolution
// ---------------------------------------------------------------------------

export interface ResolvedFileTarget {
  selector: "stack" | "volume";
  /** managed → fs under the stack dir; local → compose file's folder; volume → named volume. */
  kind: "managed" | "local" | "volume";
  /** Display name (stack or volume name). */
  label: string;
  stack?: Stack;
  project?: Project;
  volume?: string;
  /** fs root (managed) or host folder (local bind source). */
  root?: string;
  /**
   * Extra helper mounts for `local` stacks: every volume the compose file
   * declares shows up under `volumes/<basename-of-target>` next to the compose
   * folder itself, so `data/world` etc. reach into e.g. a Pterodactyl-style
   * `/home/container` bind instead of the compose directory.
   */
  mounts?: EphemeralMount[];
}

const VOLUMES_SEG = "volumes";

/**
 * Mounts for a local stack's declared volumes, one per (service, volume),
 * at `/volumes/<basename-of-target>` inside the helper — TOP-LEVEL mounts,
 * because Docker can't create mountpoints inside a read-only parent mount
 * (the compose dir itself mounts ro on read ops). Named volumes get the
 * compose-project prefix Docker gives them; relative binds resolve against
 * the compose file's folder.
 */
function composeVolumeMounts(text: string, composeDir: string, composeProject: string | null): EphemeralMount[] {
  const parsed = parseCompose(text);
  if (!parsed.ok) return [];
  const used = new Set<string>();
  const mounts: EphemeralMount[] = [];
  for (const svc of parsed.model.services) {
    for (const v of svc.volumes) {
      if (v.type === "tmpfs" || !v.source) continue;
      let source = v.source;
      if (v.type === "bind") {
        if (source.startsWith(".")) source = path.resolve(composeDir, source);
        else if (!path.posix.isAbsolute(source) && !path.win32.isAbsolute(source)) continue;
      } else {
        source = composeProject ? `${composeProject}_${source}` : source;
      }
      const base = v.target.split("/").filter(Boolean).pop() ?? "volume";
      let seg = base;
      for (let i = 2; used.has(seg); i++) seg = `${base}-${i}`;
      used.add(seg);
      const target = `/${VOLUMES_SEG}/${seg}`;
      if (mounts.some((m) => m.source === source && m.target === target)) continue;
      mounts.push({ source, target, type: v.type === "bind" ? "bind" : "volume" });
    }
  }
  return mounts;
}

async function resolveTarget(sel: FileTargetSelector, deps: FilesDeps): Promise<ResolvedFileTarget> {
  const db = deps.db ?? getDb();
  if (sel.volume) {
    return { selector: "volume", kind: "volume", label: sel.volume, volume: sel.volume };
  }
  const [stack] = await db.select().from(stacks).where(eq(stacks.id, sel.stack!)).limit(1);
  if (!stack) throw new ServiceError(404, "Stack not found.", { code: FILES_ERROR_CODES.notFound });
  const [project] = await db.select().from(projects).where(eq(projects.id, stack.projectId)).limit(1);
  if (!project)
    throw new ServiceError(404, "The project this stack belongs to was deleted.", { code: FILES_ERROR_CODES.notFound });
  if (stack.managed) {
    const root = managedStackDir(project.slug, stack.slug, deps.dataDir ?? dataDir());
    await fs.mkdir(/*turbopackIgnore: true*/ root, { recursive: true });
    return { selector: "stack", kind: "managed", label: stack.name, stack, project, root };
  }
  if (!stack.composePath) {
    throw new ServiceError(400, "This stack has no files Home can browse.", {
      code: FILES_ERROR_CODES.noFiles,
      hint: "Only stacks backed by a compose file or managed by Home have browsable files.",
    });
  }
  const root = path.dirname(stack.composePath);
  const text = await fs.readFile(stack.composePath, "utf8").catch(() => null);
  const mounts = text !== null ? composeVolumeMounts(text, root, stack.composeProject) : [];
  return { selector: "stack", kind: "local", label: stack.name, stack, project, root, mounts };
}

// ---------------------------------------------------------------------------
// Backend contract
// ---------------------------------------------------------------------------

export interface FileEntry {
  name: string;
  type: "file" | "dir";
  bytes: number;
  /** ISO timestamp. */
  mtime: string;
}

interface FileBackend {
  list(rel: string): Promise<FileEntry[]>;
  /** File bytes (≤ maxBytes) plus the full on-disk size. */
  readToBuffer(rel: string, maxBytes: number): Promise<{ data: Buffer; size: number }>;
  /** Create/overwrite, with `mkdir -p` semantics for the parent. */
  writeBuffer(rel: string, data: Buffer): Promise<void>;
  mkdir(rel: string): Promise<void>;
  remove(rel: string, recursive: boolean): Promise<void>;
}

function fsError(err: unknown, rel: string): ServiceError {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") {
    return new ServiceError(404, `"${rel || "The target"}" doesn't exist.`, { code: FILES_ERROR_CODES.notFound });
  }
  if (code === "ENOTDIR") {
    return new ServiceError(400, `"${rel}" isn't a folder.`, { code: FILES_ERROR_CODES.notADirectory });
  }
  if (code === "EISDIR") {
    return new ServiceError(400, `"${rel}" is a folder, not a file.`, { code: FILES_ERROR_CODES.isDirectory });
  }
  if (code === "ENOTEMPTY" || code === "EEXIST") {
    return new ServiceError(409, `"${rel}" isn't empty.`, {
      code: FILES_ERROR_CODES.notEmpty,
      hint: "Delete it with everything inside, or empty it first.",
    });
  }
  if (code === "EACCES" || code === "EPERM") {
    return new ServiceError(403, `Home doesn't have permission to touch "${rel}".`, { code: "permission_denied" });
  }
  return new ServiceError(500, `The file operation failed${err instanceof Error ? `: ${err.message}` : "."}`, {
    code: "fs_error",
  });
}

/** Plain fs ops under a resolved root (managed stacks). */
function hostBackend(root: string): FileBackend {
  const resolvedRoot = path.resolve(/*turbopackIgnore: true*/ root);
  const abs = (rel: string): string => {
    const resolved = path.resolve(resolvedRoot, ...rel.split("/"));
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) throw invalidPath();
    return resolved;
  };
  return {
    async list(rel) {
      const dirents = await fs
        .readdir(/*turbopackIgnore: true*/ abs(rel), { withFileTypes: true })
        .catch((err) => {
          throw fsError(err, rel);
        });
      const entries: FileEntry[] = [];
      for (const d of dirents) {
        if (d.name === ".") continue;
        const st = await fs
          .stat(/*turbopackIgnore: true*/ path.join(abs(rel), d.name))
          .catch(() => null);
        if (!st) continue;
        entries.push({
          name: d.name,
          type: st.isDirectory() ? "dir" : "file",
          bytes: st.isDirectory() ? 0 : st.size,
          mtime: st.mtime.toISOString(),
        });
      }
      return entries;
    },
    async readToBuffer(rel, maxBytes) {
      const absPath = abs(rel);
      const st = await fs.stat(/*turbopackIgnore: true*/ absPath).catch((err) => {
        throw fsError(err, rel);
      });
      if (st.isDirectory()) {
        throw new ServiceError(400, `"${rel}" is a folder, not a file.`, { code: FILES_ERROR_CODES.isDirectory });
      }
      const toRead = Math.min(st.size, maxBytes);
      if (toRead === st.size) {
        return { data: await fs.readFile(/*turbopackIgnore: true*/ absPath), size: st.size };
      }
      const fh = await fs.open(/*turbopackIgnore: true*/ absPath, "r");
      try {
        const buf = Buffer.alloc(toRead);
        const { bytesRead } = await fh.read(buf, 0, toRead, 0);
        return { data: buf.subarray(0, bytesRead), size: st.size };
      } finally {
        await fh.close();
      }
    },
    async writeBuffer(rel, data) {
      const absPath = abs(rel);
      try {
        await fs.mkdir(path.dirname(absPath), { recursive: true });
        const tmp = `${absPath}.tmp-${randomUUID().slice(0, 8)}`;
        await fs.writeFile(tmp, data);
        try {
          await fs.rename(tmp, absPath);
        } catch (err) {
          await fs.rm(tmp, { force: true }).catch(() => undefined);
          throw err;
        }
      } catch (err) {
        if (err instanceof ServiceError) throw err;
        throw fsError(err, rel);
      }
    },
    async mkdir(rel) {
      try {
        await fs.mkdir(/*turbopackIgnore: true*/ abs(rel), { recursive: true });
      } catch (err) {
        throw fsError(err, rel);
      }
    },
    async remove(rel, recursive) {
      const absPath = abs(rel);
      const st = await fs.stat(/*turbopackIgnore: true*/ absPath).catch((err) => {
        throw fsError(err, rel);
      });
      try {
        if (st.isDirectory()) {
          if (recursive) await fs.rm(absPath, { recursive: true, force: true });
          else await fs.rmdir(absPath);
        } else {
          await fs.rm(absPath, { force: true });
        }
      } catch (err) {
        throw fsError(err, rel);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Ephemeral alpine helper backend (local stacks + volumes)
// ---------------------------------------------------------------------------

const DOCKER_UNREACHABLE_CODES = new Set([
  "ENOENT",
  "ECONNREFUSED",
  "ECONNRESET",
  "EACCES",
  "EPERM",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
]);

const LIST_SCRIPT = [
  'T="$HOME_TARGET"',
  'if [ ! -e "$T" ]; then echo "HOME_ERR:missing"; exit 3; fi',
  'if [ ! -d "$T" ]; then echo "HOME_ERR:notadir"; exit 3; fi',
  'cd "$T" 2>/dev/null || { echo "HOME_ERR:denied"; exit 3; }',
  "i=0",
  "for f in .[!.]* ..?* *; do",
  '  if [ -e "$f" ]; then',
  '    stat -c \'%F|%s|%Y|%n\' "$f" 2>/dev/null',
  "    i=$((i+1))",
  `    if [ "$i" -ge ${HELPER_LIST_LIMIT} ]; then break; fi`,
  "  fi",
  "done",
].join("\n");

const READ_SCRIPT = [
  'T="$HOME_TARGET"',
  'if [ ! -e "$T" ]; then echo "HOME_ERR:missing"; exit 3; fi',
  'if [ -d "$T" ]; then echo "HOME_ERR:isdir"; exit 3; fi',
  'echo "HOME_SIZE:$(stat -c %s "$T" 2>/dev/null || echo 0)"',
  'dd if="$T" bs="$HOME_BS" skip="$HOME_SKIP" count=1 2>/dev/null | base64',
].join("\n");

const WRITE_SCRIPT = [
  'T="$HOME_TARGET"; S="$HOME_STAGE"',
  'mkdir -p "$(dirname "$T")" || { echo "HOME_ERR:mkdir"; exit 3; }',
  'cp "$S" "$T" || { echo "HOME_ERR:write"; exit 4; }',
].join("\n");

const MKDIR_SCRIPT = [
  'T="$HOME_TARGET"',
  'if [ -e "$T" ] && [ ! -d "$T" ]; then echo "HOME_ERR:exists"; exit 3; fi',
  'mkdir -p "$T" || { echo "HOME_ERR:mkdir"; exit 3; }',
].join("\n");

const DELETE_SCRIPT = [
  'T="$HOME_TARGET"',
  'if [ ! -e "$T" ]; then echo "HOME_ERR:missing"; exit 3; fi',
  'if [ -d "$T" ]; then',
  '  if [ "$HOME_RECURSIVE" = "1" ]; then',
  '    rm -rf "$T" || { echo "HOME_ERR:rm"; exit 3; }',
  "  else",
  '    rmdir "$T" 2>/dev/null || { echo "HOME_ERR:notempty"; exit 3; }',
  "  fi",
  "else",
  '  rm -f "$T" || { echo "HOME_ERR:rm"; exit 3; }',
  "fi",
].join("\n");

function helperFail(output: string, exitCode: number): ServiceError {
  const marker = output.split("\n").find((l) => l.startsWith("HOME_ERR:"));
  const tail = output
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("HOME_"))
    .slice(-4)
    .join("\n");
  switch (marker?.slice("HOME_ERR:".length)) {
    case "missing":
      return new ServiceError(404, "Not found.", { code: FILES_ERROR_CODES.notFound });
    case "notadir":
      return new ServiceError(400, "That path isn't a folder.", { code: FILES_ERROR_CODES.notADirectory });
    case "isdir":
      return new ServiceError(400, "That's a folder, not a file.", { code: FILES_ERROR_CODES.isDirectory });
    case "notempty":
      return new ServiceError(409, "The folder isn't empty.", {
        code: FILES_ERROR_CODES.notEmpty,
        hint: "Delete it with everything inside, or empty it first.",
      });
    case "exists":
      return new ServiceError(409, "A file with that name already exists.", { code: FILES_ERROR_CODES.exists });
    case "denied":
      return new ServiceError(403, "The helper can't read that folder (permission denied).", {
        code: "permission_denied",
      });
    default:
      if (exitCode === 124) {
        return new ServiceError(504, "The file helper timed out.", { code: FILES_ERROR_CODES.helperFailed });
      }
      return new ServiceError(500, `The file helper exited with code ${exitCode}.`, {
        code: FILES_ERROR_CODES.helperFailed,
        ...(tail ? { hint: tail } : {}),
      });
  }
}

/**
 * Ephemeral alpine helper bound to the target root at /mnt, plus any extra
 * mounts the target carries (a local stack's declared volumes under
 * /mnt/volumes/<seg>). Extra mounts follow the op's readOnly flag, so reads
 * never touch the disk and writes reach into mounted volumes.
 */
function helperBackend(
  docker: DockerClient,
  mount: EphemeralMount,
  deps: FilesDeps,
  extraMounts: EphemeralMount[] = [],
): FileBackend {
  const image = (deps.helperImage ?? process.env.HOME_FILES_IMAGE ?? "").trim() || DEFAULT_HELPER_IMAGE;
  const staging = backupConfig({ dataDir: deps.dataDir, backupDir: deps.backupDir });
  // Volume mounts live at top-level /volumes/<seg> (see composeVolumeMounts):
  // paths under `volumes/` map there, everything else stays under /mnt.
  const target = (rel: string) =>
    extraMounts.length > 0 && (rel === VOLUMES_SEG || rel.startsWith(`${VOLUMES_SEG}/`))
      ? `/${rel}`
      : `${HELPER_MOUNT}${rel ? `/${rel}` : ""}`;

  async function run(
    script: string,
    env: Record<string, string>,
    opts: { readOnly?: boolean; extraMounts?: EphemeralMount[]; timeoutMs?: number } = {},
  ) {
    const mounts: EphemeralMount[] = [
      { ...mount, readOnly: opts.readOnly === true },
      ...extraMounts.map((m) => ({ ...m, readOnly: opts.readOnly === true ? true : m.readOnly })),
      ...(opts.extraMounts ?? []),
    ];
    const spec: EphemeralRunSpec = {
      image,
      cmd: ["sh", "-c", script],
      mounts,
      env,
      timeoutMs: opts.timeoutMs ?? deps.helperTimeoutMs ?? HELPER_TIMEOUT_MS,
    };
    const res = await docker.runEphemeral(spec).catch((err) => {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (typeof code === "string" && DOCKER_UNREACHABLE_CODES.has(code)) {
        throw new ServiceError(503, "Docker isn't reachable.", {
          code: FILES_ERROR_CODES.dockerUnreachable,
          hint: "Check that Docker is running and Home can access its socket (DOCKER_SOCKET).",
        });
      }
      throw err;
    });
    const failed =
      res.exitCode !== 0 || res.output.split("\n").some((l) => l.startsWith("HOME_ERR:"));
    if (failed) throw helperFail(res.output, res.exitCode);
    return res;
  }

  return {
    async list(rel) {
      const res = await run(LIST_SCRIPT, { HOME_OP: "ls", HOME_TARGET: target(rel) }, { readOnly: true });
      const entries: FileEntry[] = [];
      for (const line of res.output.split("\n")) {
        if (!line || line.startsWith("HOME_")) continue;
        // "%F|%s|%Y|%n" — name is last so names containing '|' survive.
        const idx = line.indexOf("|");
        const idx2 = line.indexOf("|", idx + 1);
        const idx3 = line.indexOf("|", idx2 + 1);
        if (idx < 0 || idx2 < 0 || idx3 < 0) continue;
        const kind = line.slice(0, idx);
        const bytes = Number(line.slice(idx + 1, idx2));
        const mtime = Number(line.slice(idx2 + 1, idx3));
        const name = line.slice(idx3 + 1).trimEnd();
        if (!name || name === "." || name === "..") continue;
        const isDir = kind === "directory";
        entries.push({
          name,
          type: isDir ? "dir" : "file",
          bytes: isDir ? 0 : Number.isFinite(bytes) ? bytes : 0,
          mtime: Number.isFinite(mtime) ? new Date(mtime * 1000).toISOString() : new Date(0).toISOString(),
        });
      }
      // `volumes` lives outside /mnt — surface it in the root listing so the
      // mounted volume tree is discoverable from the compose dir root.
      if (rel === "" && extraMounts.length > 0 && !entries.some((e) => e.name === VOLUMES_SEG)) {
        entries.push({ name: VOLUMES_SEG, type: "dir", bytes: 0, mtime: new Date().toISOString() });
      }
      return entries;
    },
    async readToBuffer(rel, maxBytes) {
      const chunks: Buffer[] = [];
      let size = -1;
      for (let skip = 0; ; skip++) {
        const res = await run(
          READ_SCRIPT,
          { HOME_OP: "read", HOME_TARGET: target(rel), HOME_BS: String(HELPER_READ_CHUNK), HOME_SKIP: String(skip) },
          { readOnly: true },
        );
        let b64 = "";
        for (const line of res.output.split("\n")) {
          if (line.startsWith("HOME_SIZE:")) size = Number(line.slice("HOME_SIZE:".length)) || 0;
          else if (/^[A-Za-z0-9+/=]+$/.test(line.trim())) b64 += line.trim();
        }
        const buf = Buffer.from(b64, "base64");
        chunks.push(buf);
        const have = chunks.reduce((n, c) => n + c.length, 0);
        if (buf.length < HELPER_READ_CHUNK || have >= maxBytes || (size >= 0 && have >= size)) break;
      }
      const data = Buffer.concat(chunks).subarray(0, maxBytes);
      return { data, size: size >= 0 ? size : data.length };
    },
    async writeBuffer(rel, data) {
      // Stage the payload where the helper can see it (the shared backup
      // target), then `cp` it into place — no stdin, no size limits.
      const stageName = `files-${randomUUID()}`;
      const stageAbs = path.join(staging.dir, STAGING_DIR, stageName);
      await fs.mkdir(path.dirname(stageAbs), { recursive: true });
      await fs.writeFile(/*turbopackIgnore: true*/ stageAbs, data);
      try {
        await run(
          WRITE_SCRIPT,
          { HOME_OP: "write", HOME_TARGET: target(rel), HOME_STAGE: `${STAGING_MOUNT}/${STAGING_DIR}/${stageName}` },
          {
            extraMounts: [
              { source: staging.target.source, target: STAGING_MOUNT, type: staging.target.type, readOnly: true },
            ],
          },
        );
      } finally {
        await fs.rm(stageAbs, { force: true }).catch(() => undefined);
      }
    },
    async mkdir(rel) {
      await run(MKDIR_SCRIPT, { HOME_OP: "mkdir", HOME_TARGET: target(rel) });
    },
    async remove(rel, recursive) {
      await run(DELETE_SCRIPT, {
        HOME_OP: "rm",
        HOME_TARGET: target(rel),
        HOME_RECURSIVE: recursive ? "1" : "0",
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Demo fixture backend (mock docker fs is fake)
// ---------------------------------------------------------------------------

interface FixtureNode {
  type: "file" | "dir";
  mtime: string;
  data?: string;
}

const fixtureStores = new Map<string, Map<string, FixtureNode>>();

function fixtureSeed(): Map<string, FixtureNode> {
  const now = new Date().toISOString();
  const m = new Map<string, FixtureNode>();
  const dir = (rel: string) => m.set(rel, { type: "dir", mtime: now });
  const file = (rel: string, data: string) => m.set(rel, { type: "file", mtime: now, data });
  dir("config");
  dir("logs");
  file(
    "server.properties",
    "# Demo properties (fixture — demo mode has no real volume fs)\nserver-port=25565\nmotd=A Home demo server\n",
  );
  file("eula.txt", "eula=true\n");
  file("config/settings.json", '{\n  "demo": true\n}\n');
  file("logs/latest.log", "[12:00:00] Demo log line\n[12:00:01] Files are fixtures in demo mode.\n");
  return m;
}

export function resetFileFixturesForTests(): void {
  fixtureStores.clear();
}

function fixtureBackend(key: string): FileBackend {
  let store = fixtureStores.get(key);
  if (!store) {
    store = fixtureSeed();
    fixtureStores.set(key, store);
  }
  const m = store;
  const now = () => new Date().toISOString();
  return {
    async list(rel) {
      const node = rel === "" ? ({ type: "dir" } as FixtureNode) : m.get(rel);
      if (!node) throw new ServiceError(404, "Not found.", { code: FILES_ERROR_CODES.notFound });
      if (node.type !== "dir") {
        throw new ServiceError(400, "That path isn't a folder.", { code: FILES_ERROR_CODES.notADirectory });
      }
      const entries: FileEntry[] = [];
      for (const [p, node] of m) {
        if (parentRel(p) !== rel) continue;
        entries.push({
          name: p.slice(rel ? rel.length + 1 : 0),
          type: node.type,
          bytes: node.type === "dir" ? 0 : (node.data?.length ?? 0),
          mtime: node.mtime,
        });
      }
      return entries;
    },
    async readToBuffer(rel, maxBytes) {
      const node = m.get(rel);
      if (!node) throw new ServiceError(404, "Not found.", { code: FILES_ERROR_CODES.notFound });
      if (node.type === "dir")
        throw new ServiceError(400, "That's a folder, not a file.", { code: FILES_ERROR_CODES.isDirectory });
      const data = Buffer.from(node.data ?? "", "utf8");
      return { data: data.subarray(0, maxBytes), size: data.length };
    },
    async writeBuffer(rel, data) {
      // Materialize parent dirs so `mkdir -p` semantics hold for later lists.
      let p = parentRel(rel);
      while (p) {
        if (!m.has(p)) m.set(p, { type: "dir", mtime: now() });
        p = parentRel(p);
      }
      m.set(rel, { type: "file", mtime: now(), data: data.toString("utf8") });
    },
    async mkdir(rel) {
      const existing = m.get(rel);
      if (existing && existing.type !== "dir") {
        throw new ServiceError(409, "A file with that name already exists.", { code: FILES_ERROR_CODES.exists });
      }
      m.set(rel, { type: "dir", mtime: existing?.mtime ?? now() });
    },
    async remove(rel, recursive) {
      const node = m.get(rel);
      if (!node) throw new ServiceError(404, "Not found.", { code: FILES_ERROR_CODES.notFound });
      const prefix = `${rel}/`;
      const children = [...m.keys()].filter((k) => k.startsWith(prefix));
      if (node.type === "dir" && children.length > 0 && !recursive) {
        throw new ServiceError(409, "The folder isn't empty.", {
          code: FILES_ERROR_CODES.notEmpty,
          hint: "Delete it with everything inside, or empty it first.",
        });
      }
      for (const k of children) m.delete(k);
      m.delete(rel);
    },
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface FilesDeps {
  db?: Db;
  docker?: DockerClient;
  /** HOME_DATA_DIR equivalent. */
  dataDir?: string;
  /** HOME_BACKUP_DIR equivalent (staging for helper writes). */
  backupDir?: string;
  helperImage?: string;
  helperTimeoutMs?: number;
}

function backendFor(t: ResolvedFileTarget, deps: FilesDeps): FileBackend {
  if (t.kind === "managed") return hostBackend(t.root!);
  const docker = deps.docker ?? getDocker();
  if (docker.mode === "demo") {
    return fixtureBackend(t.selector === "volume" ? `volume:${t.volume}` : `stack:${t.stack!.id}`);
  }
  const mount: EphemeralMount =
    t.kind === "volume"
      ? { source: t.volume!, target: HELPER_MOUNT, type: "volume" }
      : { source: t.root!, target: HELPER_MOUNT, type: "bind" };
  return helperBackend(docker, mount, deps, t.mounts);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Dirs first, then files; each group sorted by name (natural order). */
function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries.sort((a, b) =>
    a.type === b.type ? collator.compare(a.name, b.name) : a.type === "dir" ? -1 : 1,
  );
}

export interface FileListResult {
  entries: FileEntry[];
  /** The normalized relative path that was listed. */
  path: string;
  target: { kind: ResolvedFileTarget["kind"]; name: string };
}

export async function listFiles(
  sel: FileTargetSelector,
  rawPath: string | null | undefined,
  deps: FilesDeps = {},
): Promise<FileListResult> {
  const t = await resolveTarget(sel, deps);
  const rel = normalizeRelPath(rawPath);
  const entries = sortEntries(await backendFor(t, deps).list(rel));
  return { entries, path: rel, target: { kind: t.kind, name: t.label } };
}

export interface FileReadResult {
  content: string;
  /** Full file size in bytes (may exceed content length when truncated). */
  bytes: number;
  truncated: boolean;
}

export async function readFile(
  sel: FileTargetSelector,
  rawPath: string | null | undefined,
  deps: FilesDeps = {},
): Promise<FileReadResult> {
  const t = await resolveTarget(sel, deps);
  const rel = normalizeRelPath(rawPath);
  if (!rel) throw invalidPath("Pick a file to read.");
  const { data, size } = await backendFor(t, deps).readToBuffer(rel, MAX_READ_BYTES);
  return { content: data.toString("utf8"), bytes: size, truncated: size > data.length };
}

export async function writeFile(
  sel: FileTargetSelector,
  rawPath: string | null | undefined,
  content: string | Buffer,
  deps: FilesDeps = {},
): Promise<{ ok: true; path: string }> {
  const t = await resolveTarget(sel, deps);
  const rel = normalizeRelPath(rawPath);
  if (!rel) throw invalidPath("Pick a file path to write.");
  const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  if (data.length > MAX_WRITE_BYTES) {
    throw new ServiceError(
      413,
      `Files written through the editor can be at most ${Math.round(MAX_WRITE_BYTES / 1000)} kB.`,
      { code: FILES_ERROR_CODES.tooLarge, field: "content" },
    );
  }
  await backendFor(t, deps).writeBuffer(rel, data);
  return { ok: true, path: rel };
}

export async function makeDirectory(
  sel: FileTargetSelector,
  rawPath: string | null | undefined,
  rawName: string | null | undefined,
  deps: FilesDeps = {},
): Promise<{ ok: true; path: string }> {
  const t = await resolveTarget(sel, deps);
  const dir = normalizeRelPath(rawPath);
  const name = normalizeEntryName(rawName);
  const rel = joinRel(dir, name);
  await backendFor(t, deps).mkdir(rel);
  return { ok: true, path: rel };
}

export async function deleteEntry(
  sel: FileTargetSelector,
  rawPath: string | null | undefined,
  opts: { recursive?: boolean } = {},
  deps: FilesDeps = {},
): Promise<{ ok: true; path: string }> {
  const t = await resolveTarget(sel, deps);
  const rel = normalizeRelPath(rawPath);
  if (!rel) throw invalidPath("Can't delete the root folder.");
  await backendFor(t, deps).remove(rel, opts.recursive === true);
  return { ok: true, path: rel };
}

export interface UploadFileInput {
  name: string;
  data: Buffer;
}

export async function saveUploads(
  sel: FileTargetSelector,
  rawDir: string | null | undefined,
  files: UploadFileInput[],
  deps: FilesDeps = {},
): Promise<{ ok: true; files: string[] }> {
  const t = await resolveTarget(sel, deps);
  const dir = normalizeRelPath(rawDir, "dir");
  if (files.length === 0) {
    throw new ServiceError(400, "No files to upload.", { code: "invalid_request", field: "files" });
  }
  if (files.length > MAX_UPLOAD_FILES) {
    throw new ServiceError(400, `Upload at most ${MAX_UPLOAD_FILES} files at once.`, {
      code: FILES_ERROR_CODES.tooLarge,
      field: "files",
    });
  }
  const backend = backendFor(t, deps);
  const saved: string[] = [];
  for (const f of files) {
    if (f.data.length > MAX_UPLOAD_BYTES) {
      throw new ServiceError(413, `"${f.name}" is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`, {
        code: FILES_ERROR_CODES.tooLarge,
        field: "files",
      });
    }
    const name = normalizeEntryName(f.name, "files");
    await backend.writeBuffer(joinRel(dir, name), f.data);
    saved.push(joinRel(dir, name));
  }
  return { ok: true, files: saved };
}
