import { createHash, randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { isMap, parseDocument, YAMLMap } from "yaml";
import { z } from "zod";
import type {
  CreateServerInput,
  MinecraftBackup,
  MinecraftCandidate,
  MinecraftEdition,
  MinecraftServer,
  MinecraftServerStatus,
  MinecraftServerType,
  Player,
} from "@/lib/adapters/minecraft";
import { DEFAULT_HELPER_IMAGE } from "@/lib/backups/config";
import { createBackup } from "@/lib/backups/service";
import { parseCompose } from "@/lib/compose/parse";
import type { ComposeRunner } from "@/lib/compose/runner";
import { writeAudit } from "@/lib/db/audit";
import { getDb, type Db } from "@/lib/db/client";
import { deployments, projects, stacks, type Deployment, type Project, type Stack } from "@/lib/db/schema";
import {
  enqueueDeployment,
  isDeploymentActive,
  serializeDeploymentError,
  toDeploymentView,
  type DeployAction,
  type DeploymentView,
} from "@/lib/deploy/engine";
import { getDocker } from "@/lib/docker";
import type { ContainerSummary, DockerClient } from "@/lib/docker/types";
import { workloadKey } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { writeFile } from "@/lib/files/service";
import { inspectComposeFile, latestDeploymentRows } from "@/lib/projects/service";
import {
  createProject,
  createStack,
  deleteStack,
  managedStackDir,
  updateStack,
} from "@/lib/stacks/service";
import { stripAnsi } from "@/lib/strip-ansi";
import { buildMinecraftCompose, DEFAULT_MEMORY_MB, DEFAULT_PORT, JAVA_SERVER_TYPES } from "./compose";
import {
  fetchModFile,
  latestGameVersion,
  listModVersions,
  loadersForServerType,
  MAX_MOD_FILE_BYTES,
  searchModrinth,
  type ModHit,
  type ModKind,
  type ModSearchResult,
  type ModrinthDeps,
  type ResolvedModFile,
} from "./modrinth";
import {
  extractZipEntry,
  isClientOnlyFile,
  loaderFromDependencies,
  parseModrinthIndex,
  previewPackZip,
  readZipEntries,
  safePackPath,
  serverTypesForLoader,
  type MrpackIndexFile,
  type PackFileView,
  type PackPreview,
  type PackSuggestion,
} from "./mrpack";

/**
 * Minecraft module service. A Minecraft server is a managed `inline` stack
 * inside the auto-created "Minecraft" project (slug `minecraft`). Server facts
 * (edition, type, version, port, memory) are read back from the generated
 * compose file so what Home reports is what actually deploys. Console commands
 * run `rcon-cli <command>` inside the running container via `execInContainer`;
 * in demo mode they return fixture output instead.
 */

export const MINECRAFT_PROJECT_SLUG = "minecraft";
export const MINECRAFT_PROJECT_NAME = "Minecraft";

export const MIN_NAME = 3;
export const MAX_NAME = 32;
export const MIN_PORT = 1024;
export const MAX_PORT = 65535;
export const MIN_MEMORY_MB = 512;
export const MAX_MEMORY_MB = 65536;
export const MAX_COMMAND_CHARS = 120;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]*[A-Za-z0-9]$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
/** Chars that could smuggle a second command into the console line. */
const COMMAND_REJECT_RE = /[\r\n;`\\]/;

export interface MinecraftDeps {
  db?: Db;
  dataDir?: string;
  docker?: DockerClient | null;
  runner?: ComposeRunner;
  userId?: string | null;
  /** Modrinth plumbing (injectable fetch / demo override) for mods + pack imports. */
  modrinth?: ModrinthDeps;
}

// ---------------------------------------------------------------------------
// Input schema + validation
// ---------------------------------------------------------------------------

export const createMinecraftServerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(MIN_NAME, `Names are at least ${MIN_NAME} characters.`)
    .max(MAX_NAME, `Names are at most ${MAX_NAME} characters.`)
    .regex(NAME_RE, "Use letters, numbers, spaces, dashes or underscores — and start and end with a letter or number."),
  edition: z.enum(["java", "bedrock"]),
  type: z.enum(["vanilla", "paper", "fabric", "forge", "purpur", "bedrock"]).optional(),
  version: z
    .string()
    .trim()
    .regex(VERSION_RE, "Use a version like 1.21.1, or latest.")
    .optional(),
  port: z.number().int().min(MIN_PORT).max(MAX_PORT).optional(),
  memoryMb: z.number().int().min(MIN_MEMORY_MB).max(MAX_MEMORY_MB).optional(),
  maxPlayers: z.number().int().min(1).max(1000).optional(),
  eula: z.literal(true, "You must accept the Minecraft EULA to run a server."),
});

export const minecraftCommandSchema = z.object({
  command: z.string().min(1, "Enter a command.").max(500),
});

export const MINECRAFT_ACTIONS = ["start", "stop", "restart"] as const;
export type MinecraftAction = (typeof MINECRAFT_ACTIONS)[number];

const ACTION_TO_DEPLOY: Record<MinecraftAction, DeployAction> = {
  start: "up",
  stop: "down",
  restart: "restart",
};

/** Validate the bits the route schema can't know about; throws ServiceError with `field` set. */
function validateServerInput(input: CreateServerInput): void {
  const name = input.name.trim();
  if (name.length < MIN_NAME || name.length > MAX_NAME || !NAME_RE.test(name)) {
    throw new ServiceError(400, "Server names are 3–32 letters, numbers, spaces, dashes or underscores — starting and ending with a letter or number.", {
      code: "invalid_name",
      field: "name",
    });
  }
  if (input.edition === "java" && input.type === "bedrock") {
    throw new ServiceError(400, "Pick a Java server type, or switch the edition to Bedrock.", {
      code: "invalid_type",
      field: "type",
    });
  }
  if (input.edition === "bedrock" && input.type && !JAVA_SERVER_TYPES.includes(input.type) && input.type !== "bedrock") {
    throw new ServiceError(400, "Unknown server type.", { code: "invalid_type", field: "type" });
  }
  const version = input.version.trim();
  if (version !== "latest" && !VERSION_RE.test(version)) {
    throw new ServiceError(400, "Use a version like 1.21.1, or latest.", { code: "invalid_version", field: "version" });
  }
  const port = input.port ?? DEFAULT_PORT[input.edition];
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new ServiceError(400, `Ports run from ${MIN_PORT} to ${MAX_PORT}.`, {
      code: "invalid_port",
      field: "port",
      hint: `The default for ${input.edition === "bedrock" ? "Bedrock" : "Java"} is ${DEFAULT_PORT[input.edition]}.`,
    });
  }
  if (input.edition === "java") {
    const memory = input.memoryMb ?? DEFAULT_MEMORY_MB;
    if (!Number.isInteger(memory) || memory < MIN_MEMORY_MB || memory > MAX_MEMORY_MB) {
      throw new ServiceError(400, `Memory runs from ${MIN_MEMORY_MB} MB to ${MAX_MEMORY_MB} MB.`, {
        code: "invalid_memory",
        field: "memoryMb",
      });
    }
    if (input.maxPlayers !== undefined && (!Number.isInteger(input.maxPlayers) || input.maxPlayers < 1 || input.maxPlayers > 1000)) {
      throw new ServiceError(400, "Player slots run from 1 to 1000.", { code: "invalid_max_players", field: "maxPlayers" });
    }
  }
  if (input.eula !== true) {
    throw new ServiceError(400, "You must accept the Minecraft EULA to run a server.", {
      code: "eula_required",
      field: "eula",
      hint: "Read https://www.minecraft.net/eula and tick the box.",
    });
  }
}

/** Strip the leading `/` players type in-game, then apply the command rules. */
export function cleanMinecraftCommand(raw: string): string {
  const trimmed = raw.trim();
  const cmd = trimmed.replace(/^\/+/, "");
  if (!cmd) {
    throw new ServiceError(400, "Enter a command.", { code: "empty_command", field: "command" });
  }
  if (cmd.length > MAX_COMMAND_CHARS) {
    throw new ServiceError(400, `Commands are limited to ${MAX_COMMAND_CHARS} characters.`, {
      code: "command_too_long",
      field: "command",
    });
  }
  if (COMMAND_REJECT_RE.test(cmd)) {
    throw new ServiceError(400, "Commands are a single line — no ;, \\ or backticks.", {
      code: "invalid_command",
      field: "command",
      hint: "Send one command at a time.",
    });
  }
  return cmd;
}

// ---------------------------------------------------------------------------
// Project + stack lookups
// ---------------------------------------------------------------------------

async function minecraftProject(db: Db): Promise<Project | null> {
  const rows = await db.select().from(projects).where(eq(projects.slug, MINECRAFT_PROJECT_SLUG)).limit(1);
  return rows[0] ?? null;
}

async function ensureMinecraftProject(deps: MinecraftDeps): Promise<{ project: Project; db: Db }> {
  const db = deps.db ?? getDb();
  const existing = await minecraftProject(db);
  if (existing) return { project: existing, db };
  const project = await createProject(
    { name: MINECRAFT_PROJECT_NAME, icon: "box", description: "Minecraft game servers" },
    deps,
  );
  return { project, db };
}

async function minecraftStacks(db: Db, project: Project): Promise<Stack[]> {
  return db.select().from(stacks).where(eq(stacks.projectId, project.id)).orderBy(asc(stacks.createdAt));
}

async function minecraftStackOr404(id: string, db: Db): Promise<{ stack: Stack; project: Project }> {
  const stackRows = await db.select().from(stacks).where(eq(stacks.id, id)).limit(1);
  const project = await minecraftProject(db);
  const stack = stackRows[0];
  if (!stack || !project || stack.projectId !== project.id) {
    throw new ServiceError(404, "Minecraft server not found.", { code: "not_found" });
  }
  return { stack, project };
}

// ---------------------------------------------------------------------------
// Server spec: parse the generated compose file back into typed fields
// ---------------------------------------------------------------------------

interface ServerSpec {
  edition: MinecraftEdition;
  type: MinecraftServerType;
  version: string;
  port: number;
  memoryMb: number;
  maxPlayers: number | null;
  /** Container path holding the server dir ("/data", "/home/container"…); null when unknown. */
  serverDir: string | null;
  /** itzg JVM_OPTS env, when the compose sets it. */
  jvmOpts: string | null;
  /** itzg USE_AIKAR_FLAGS env. */
  aikarFlags: boolean;
  /** The compose `command:` line (adopted plain-java servers), when set. */
  command: string | null;
  /** The compose image is an itzg/minecraft-* image (env-driven JVM knobs apply). */
  itzg: boolean;
}

const DEFAULT_SPEC: ServerSpec = {
  edition: "java",
  type: "vanilla",
  version: "latest",
  port: DEFAULT_PORT.java,
  memoryMb: DEFAULT_MEMORY_MB,
  maxPlayers: null,
  serverDir: null,
  jvmOpts: null,
  aikarFlags: false,
  command: null,
  itzg: false,
};

/**
 * Containers bound to a server stack: by workload key (compose project label /
 * swarm service name), or — for adopted standalone containers, which carry no
 * labels — by container name equal to the stack's composeProject.
 */
function stackContainers(stack: Pick<Stack, "composeProject">, containers: ContainerSummary[]): ContainerSummary[] {
  return containers.filter((c) => {
    const key = workloadKey(c);
    if (key) return key === stack.composeProject;
    return c.name === stack.composeProject;
  });
}

/** Game-port hint from a container's published/exposed ports (Java first — a dual-stack Geyser still reports Java). */
function portHint(c: ContainerSummary): { edition: MinecraftEdition; port: number } | null {
  const hit = (want: number) => (c.ports ?? []).find((p) => p.privatePort === want || p.publicPort === want);
  const java = hit(DEFAULT_PORT.java);
  if (java) return { edition: "java", port: java.publicPort ?? java.privatePort };
  const bedrock = hit(DEFAULT_PORT.bedrock);
  if (bedrock) return { edition: "bedrock", port: bedrock.publicPort ?? bedrock.privatePort };
  return null;
}

/** Edition guess from the image reference (itzg/minecraft-bedrock-server → bedrock). */
function imageEdition(image: string): MinecraftEdition | null {
  if (!/minecraft/i.test(image)) return null;
  return /bedrock/i.test(image) ? "bedrock" : "java";
}

/**
 * Best-effort spec for servers whose compose file Home can't read (adopted
 * stacks, or none exists): edition + port come from the bound containers,
 * everything else defaults.
 */
function specFromContainers(mine: ContainerSummary[]): ServerSpec {
  const primary =
    mine.find((c) => imageEdition(c.image) !== null) ?? mine.find((c) => portHint(c) !== null) ?? mine[0];
  const edition = (primary ? imageEdition(primary.image) ?? portHint(primary)?.edition ?? null : null) ?? "java";
  const port = primary ? portHint(primary)?.port ?? DEFAULT_PORT[edition] : DEFAULT_PORT[edition];
  return {
    edition,
    type: edition === "bedrock" ? "bedrock" : "vanilla",
    version: "latest",
    port,
    memoryMb: edition === "java" ? DEFAULT_MEMORY_MB : 0,
    maxPlayers: null,
    serverDir: null,
    jvmOpts: null,
    aikarFlags: false,
    command: null,
    itzg: false,
  };
}

// ---------------------------------------------------------------------------
// Server-type probing (adopted servers)
//
// Pterodactyl-style and hand-rolled composes run a plain JDK + server.jar with
// no TYPE env to read. The only reliable signal left is the on-disk layout:
// paper writes paper configs under config/, fabric leaves .fabric + a launcher
// jar, forge leaves fml.toml/user_jvm_args.txt. Running containers get probed
// via `docker exec ls`; stopped ones via a throwaway helper mounted on the
// compose volume source.
// ---------------------------------------------------------------------------

const SERVER_DIR_CANDIDATES = ["/home/container", "/data", "/server", "/minecraft"];
const SAFE_DIR = /^[a-zA-Z0-9_./-]{1,200}$/;
const PROBE_HELPER_IMAGE = (process.env.HOME_BACKUP_IMAGE ?? "").trim() || DEFAULT_HELPER_IMAGE;

interface ServerListing {
  base: Set<string>;
  config: Set<string>;
  mods: Set<string>;
}

// Always exit 0 — a server without a mods dir would otherwise make the last
// `ls` fail and discard a perfectly good listing.
const probeScript = (dir: string) =>
  `[ -d "${dir}" ] || exit 0; ls -A "${dir}"; echo "@@"; ls -A "${dir}/config" 2>/dev/null; echo "@@"; ls -A "${dir}/mods" 2>/dev/null; exit 0`;

function parseListing(output: string): ServerListing {
  const toSet = (s: string | undefined) =>
    new Set((s ?? "").split("\n").map((l) => l.trim()).filter((l) => l.length > 0));
  const [base, config, mods] = output.split(/^@@$/m);
  return { base: toSet(base), config: toSet(config), mods: toSet(mods) };
}

/** True when the listing contains the files every MC server dir grows. */
function looksLikeServerDir(l: ServerListing): boolean {
  return [
    "server.jar",
    "server.properties",
    "eula.txt",
    "logs",
    "world",
    "plugins",
    "mods",
    "config",
    "libraries",
    "versions",
  ].some((n) => l.base.has(n));
}

export function typeFromListing(l: ServerListing): MinecraftServerType | null {
  const anyMatch = (set: Set<string>, re: RegExp) => [...set].some((n) => re.test(n));
  // Purpur keeps paper configs — check it first.
  if (l.base.has("purpur.yml") || anyMatch(l.config, /^purpur.*\.yml$/i)) return "purpur";
  if (l.base.has("paper.yml") || l.base.has(".paper") || anyMatch(l.config, /^paper.*\.yml$/i)) return "paper";
  if (
    l.base.has(".fabric") ||
    l.base.has("fabric-server-launcher.properties") ||
    l.base.has("fabric-server-launch.jar") ||
    l.base.has("fabric_loader_dependencies.json") ||
    anyMatch(l.base, /^fabric.*(loader|installer).*\.jar$/i) ||
    anyMatch(l.mods, /fabric/i)
  ) {
    return "fabric";
  }
  if (
    l.base.has("fml.toml") ||
    anyMatch(l.base, /^forge.*\.jar$/i) ||
    anyMatch(l.mods, /forge/i) ||
    (l.base.has("run.sh") && l.base.has("user_jvm_args.txt"))
  ) {
    return "forge";
  }
  return null;
}

/** Detected type per probe target — files don't churn, so 5 minutes is safe. */
const probeCache = new Map<string, { at: number; type: MinecraftServerType | null }>();
const PROBE_CACHE_TTL_MS = 300_000;

function cachedProbeType(key: string): MinecraftServerType | null | undefined {
  const hit = probeCache.get(key);
  if (hit && Date.now() - hit.at < PROBE_CACHE_TTL_MS) return hit.type;
  probeCache.delete(key);
  return undefined;
}

async function probeViaExec(docker: DockerClient, containerId: string, dir: string): Promise<ServerListing | null> {
  const res = await docker
    .execInContainer(containerId, ["sh", "-c", probeScript(dir)], { timeoutMs: 5_000 })
    .catch(() => null);
  return res && res.exitCode === 0 ? parseListing(res.output) : null;
}

async function probeViaBind(
  docker: DockerClient,
  mount: { source: string; type: "bind" | "volume" },
): Promise<ServerListing | null> {
  const res = await docker
    .runEphemeral({
      image: PROBE_HELPER_IMAGE,
      cmd: ["sh", "-c", probeScript("/d")],
      mounts: [{ source: mount.source, target: "/d", type: mount.type, readOnly: true }],
      timeoutMs: 45_000,
    })
    .catch(() => null);
  return res ? parseListing(res.output) : null;
}

/**
 * Detect the server type from on-disk files. Tries the running container's
 * volume-target dirs first; for stopped servers probes each compose volume
 * source through a helper container. Returns null when nothing classifies.
 */
async function probeServerType(
  docker: DockerClient,
  running: ContainerSummary | undefined,
  volumes: { target: string; source?: string; type: "volume" | "bind" | "tmpfs" }[],
): Promise<MinecraftServerType | null> {
  if (running) {
    const dirs = [
      ...volumes.map((v) => v.target),
      ...SERVER_DIR_CANDIDATES,
    ].filter((d, i, all) => SAFE_DIR.test(d) && all.indexOf(d) === i);
    for (const dir of dirs) {
      const cacheKey = `exec:${running.id}:${dir}`;
      const hit = cachedProbeType(cacheKey);
      if (hit !== undefined) {
        if (hit !== null) return hit;
        continue;
      }
      const l = await probeViaExec(docker, running.id, dir);
      const type = l && looksLikeServerDir(l) ? typeFromListing(l) : null;
      probeCache.set(cacheKey, { at: Date.now(), type });
      if (l && looksLikeServerDir(l)) return type;
    }
    return null;
  }
  for (const v of volumes) {
    if (!v.source || v.type === "tmpfs") continue;
    const cacheKey = `bind:${v.source}`;
    const hit = cachedProbeType(cacheKey);
    if (hit !== undefined) {
      if (hit !== null) return hit;
      continue;
    }
    const l = await probeViaBind(docker, { source: v.source, type: v.type });
    const type = l && looksLikeServerDir(l) ? typeFromListing(l) : null;
    probeCache.set(cacheKey, { at: Date.now(), type });
    if (l && looksLikeServerDir(l)) return type;
  }
  return null;
}

function parseMemoryMb(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([MG])B?$/i.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round(m[2].toUpperCase() === "G" ? n * 1024 : n);
}

function parseMaxPlayers(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function specFor(
  stack: Stack,
  containers?: ContainerSummary[],
  docker?: DockerClient | null,
): Promise<ServerSpec> {
  const running = (containers ?? []).find((c) => c.state === "running");
  const probeType = async (
    type: MinecraftServerType,
    edition: MinecraftEdition,
    volumes: { target: string; source?: string; type: "volume" | "bind" | "tmpfs" }[],
  ): Promise<MinecraftServerType> => {
    // No TYPE env → read the on-disk layout (adopted Pterodactyl/plain-java
    // servers). Only when the stack is bound to a server we can see.
    if (type !== "vanilla" || edition !== "java" || !docker || docker.mode === "demo") return type;
    const probed = await probeServerType(docker, running, volumes).catch(() => null);
    return probed ?? type;
  };

  const text = stack.composePath ? await fs.readFile(stack.composePath, "utf8").catch(() => null) : null;
  const parsed = text !== null ? parseCompose(text) : null;
  const svc = parsed?.ok && parsed.model.services.length > 0 ? parsed.model.services[0] : null;
  if (!svc) {
    const base = containers && containers.length > 0 ? specFromContainers(containers) : DEFAULT_SPEC;
    return { ...base, type: await probeType(base.type, base.edition, []) };
  }
  const env = svc.environment;
  const bedrock = (svc.image ?? "").includes("minecraft-bedrock-server");
  const edition: MinecraftEdition = bedrock ? "bedrock" : "java";
  const rawType = (env.TYPE ?? "").toLowerCase();
  const type: MinecraftServerType = bedrock
    ? "bedrock"
    : (JAVA_SERVER_TYPES as readonly string[]).includes(rawType)
      ? (rawType as MinecraftServerType)
      : "vanilla";
  const version = env.VERSION?.trim() ? env.VERSION.trim() : "latest";
  const published = svc.ports.find((p) => p.published !== undefined)?.published;
  const serverDir =
    svc.volumes.find((v) => SERVER_DIR_CANDIDATES.includes(v.target))?.target ?? svc.volumes[0]?.target ?? null;
  return {
    edition,
    type: await probeType(type, edition, svc.volumes),
    version,
    port: published ?? DEFAULT_PORT[edition],
    memoryMb: parseMemoryMb(env.MEMORY) ?? (edition === "java" ? DEFAULT_MEMORY_MB : 0),
    maxPlayers: parseMaxPlayers(env.MAX_PLAYERS),
    serverDir,
    jvmOpts: env.JVM_OPTS?.trim() ? env.JVM_OPTS.trim() : null,
    aikarFlags: /^true$/i.test(env.USE_AIKAR_FLAGS ?? ""),
    command: svc.command,
    itzg: /itzg\/minecraft/i.test(svc.image ?? ""),
  };
}

// ---------------------------------------------------------------------------
// Status + players
// ---------------------------------------------------------------------------

function statusFor(containers: ContainerSummary[], deploying: boolean): MinecraftServerStatus {
  if (containers.some((c) => c.state === "restarting" || c.state === "dead")) return "crashed";
  if (containers.some((c) => c.state === "running" || c.state === "paused")) return "running";
  if (containers.some((c) => c.state === "created")) return "starting";
  if (containers.length === 0) return deploying ? "starting" : "stopped";
  return "stopped";
}

const DEMO_PLAYER_POOL = ["alex", "sam", "mika", "steve", "river"];

/** Deterministic demo fixture: 0–3 online players derived from the stack id. */
function demoPlayers(stackId: string): Player[] {
  const h = [...stackId].reduce((a, c) => a + c.charCodeAt(0), 0);
  const n = h % 4;
  return DEMO_PLAYER_POOL.slice(0, n).map((name, i) => ({
    name,
    uuid: `demo-${stackId.slice(0, 8)}-${i}`,
    online: true,
    op: i === 0,
  }));
}

/** Parse `list` rcon output: "There are 2 of a max of 20 players online: alex, sam". */
export function parsePlayerList(output: string): { online: number; max: number; names: string[] } | null {
  const m = /There are (\d+) of a max of (\d+) players online(?::\s*(.*))?/i.exec(output);
  if (!m) return null;
  const names = (m[3] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return { online: Number(m[1]), max: Number(m[2]), names };
}

async function playersFor(
  spec: ServerSpec,
  stack: Stack,
  containers: ContainerSummary[],
  docker: DockerClient | null,
): Promise<{ online: number; max: number }> {
  const max = spec.maxPlayers ?? (spec.edition === "bedrock" ? 10 : 20);
  const running = containers.find((c) => c.state === "running");
  if (!running) return { online: 0, max };
  if (!docker) return { online: 0, max };
  if (docker.mode === "demo") {
    return { online: Math.min(demoPlayers(stack.id).length, max), max };
  }
  if (spec.edition === "bedrock") return { online: 0, max };
  try {
    const res = await docker.execInContainer(running.id, ["rcon-cli", "list"], { timeoutMs: 2_500 });
    const parsed = parsePlayerList(res.output);
    return { online: parsed?.names.length ?? 0, max: parsed?.max ?? max };
  } catch {
    return { online: 0, max };
  }
}

async function toServerView(
  stack: Stack,
  containers: ContainerSummary[],
  deploying: boolean,
  docker: DockerClient | null,
): Promise<MinecraftServer> {
  const mine = stackContainers(stack, containers);
  const spec = await specFor(stack, mine, docker);
  const running = mine.find((c) => c.state === "running");
  const status = statusFor(mine, deploying);
  const players = status === "running" ? await playersFor(spec, stack, mine, docker) : { online: 0, max: spec.maxPlayers ?? (spec.edition === "bedrock" ? 10 : 20) };
  return {
    id: stack.id,
    name: stack.name,
    edition: spec.edition,
    type: spec.type,
    version: spec.version,
    port: spec.port,
    status,
    players,
    memoryMb: spec.memoryMb,
    managed: stack.managed,
    // Files-API path of the server dir inside the stack target: managed stacks
    // bind ./data directly; adopted stacks reach their data dir through the
    // compose volume mounted at volumes/<basename-of-target>.
    filesRoot: stack.managed
      ? "data"
      : spec.serverDir
        ? `volumes/${spec.serverDir.split("/").filter(Boolean).pop()}`
        : "volumes",
    jvmOpts: spec.jvmOpts,
    aikarFlags: spec.aikarFlags,
    command: spec.command,
    itzg: spec.itzg,
    composeEditable: stack.composePath !== null,
    ...(running ? { containerId: running.id } : {}),
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function listMinecraftServers(deps: MinecraftDeps = {}): Promise<MinecraftServer[]> {
  const db = deps.db ?? getDb();
  const project = await minecraftProject(db);
  if (!project) return [];
  const docker = deps.docker === undefined ? getDocker() : deps.docker;
  const rows = await minecraftStacks(db, project);
  let containers: ContainerSummary[] = [];
  let deploying = new Set<string>();
  try {
    containers = await docker!.listContainers();
    const latest = await latestDeploymentRows(db);
    deploying = new Set(latest.filter((d) => isDeploymentActive(d.id)).map((d) => d.stackId));
  } catch {
    // Docker unreachable: report every server as stopped rather than failing the page.
  }
  return Promise.all(rows.map((s) => toServerView(s, containers, deploying.has(s.id), docker)));
}

export async function getMinecraftServer(id: string, deps: MinecraftDeps = {}): Promise<MinecraftServer> {
  const db = deps.db ?? getDb();
  const { stack } = await minecraftStackOr404(id, db);
  const docker = deps.docker === undefined ? getDocker() : deps.docker;
  let containers: ContainerSummary[] = [];
  let deploying = false;
  try {
    containers = await docker!.listContainers();
    const latest = (await latestDeploymentRows(db)).filter((d) => d.stackId === stack.id);
    deploying = latest.length > 0 && isDeploymentActive(latest[0].id);
  } catch {
    /* docker unreachable */
  }
  return toServerView(stack, containers, deploying, docker);
}

/**
 * Validate → ensure the Minecraft project → create the inline stack (compose +
 * .env with a generated RCON password) → enqueue an `up` deployment.
 */
export async function createMinecraftServer(
  input: CreateServerInput,
  deps: MinecraftDeps = {},
): Promise<{ server: MinecraftServer; deployment: DeploymentView }> {
  // type/version are optional on the wire — normalize before validating.
  const clean: CreateServerInput = {
    ...input,
    name: (input.name ?? "").trim(),
    type: input.type ?? (input.edition === "bedrock" ? "bedrock" : "vanilla"),
    version: (input.version ?? "").trim() || "latest",
  };
  const name = clean.name;
  validateServerInput(clean);
  const { project, db } = await ensureMinecraftProject(deps);
  const docker = deps.docker === undefined ? safeDocker() : deps.docker;

  const port = clean.port ?? DEFAULT_PORT[clean.edition];
  const existing = await minecraftStacks(db, project);
  // Adopted servers may not have a readable compose file — their port comes
  // from the bound containers, so a new server can't steal the same host port.
  const containers = docker ? await docker.listContainers().catch(() => []) : [];
  for (const s of existing) {
    const spec = await specFor(s, stackContainers(s, containers), docker);
    if (spec.port === port) {
      throw new ServiceError(409, `Port ${port} is already used by ${s.name}.`, {
        code: "port_in_use",
        field: "port",
        hint: "Pick another port, or stop and delete the other server first.",
      });
    }
  }

  const compose = buildMinecraftCompose({ ...clean, port });
  const env = clean.edition === "java" ? `RCON_PASSWORD=${randomBytes(16).toString("hex")}\n` : "";
  const stack = await createStack(
    project.id,
    { source: "inline", name, compose, env, deploy: false },
    { db: deps.db, dataDir: deps.dataDir, docker, userId: deps.userId },
  );

  const deployment = await enqueueDeployment(
    { stackId: stack.id, trigger: "create", action: "up" },
    { db, dataDir: deps.dataDir, runner: deps.runner },
  );
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "minecraft.server.create",
      target: name,
      details: { stackId: stack.id, deploymentId: deployment.id, edition: clean.edition, type: clean.type ?? (clean.edition === "bedrock" ? "bedrock" : "vanilla"), version: clean.version, port },
    },
    db,
  );
  return { server: await toServerView(stack, [], true, docker), deployment: toDeploymentView(deployment) };
}

/** Enqueue a start/stop/restart deployment for the server. */
export async function runMinecraftAction(
  id: string,
  action: MinecraftAction,
  deps: MinecraftDeps = {},
): Promise<DeploymentView> {
  const db = deps.db ?? getDb();
  const { stack } = await minecraftStackOr404(id, db);
  if (!stack.composePath) {
    // Adopted workload with no compose file Home can read: act on its
    // containers directly (never removed — a "stop" stays a docker stop).
    return runDirectContainerAction(stack, action, db, deps);
  }
  const deployment = await enqueueDeployment(
    { stackId: stack.id, trigger: "manual", action: ACTION_TO_DEPLOY[action] },
    { db, dataDir: deps.dataDir, runner: deps.runner },
  );
  await writeAudit(
    { userId: deps.userId ?? null, action: `minecraft.server.${action}`, target: stack.name, details: { stackId: stack.id, deploymentId: deployment.id } },
    db,
  );
  return toDeploymentView(deployment);
}

const ACTION_VERB: Record<MinecraftAction, string> = { start: "Started", stop: "Stopped", restart: "Restarted" };

/**
 * Start/stop/restart for adopted stacks with no readable compose file: plain
 * docker actions on the bound containers — never a compose down, so the user's
 * containers are stopped, not removed. Recorded as a finished deployment row
 * so it still appears in the project's history.
 */
async function runDirectContainerAction(
  stack: Stack,
  action: MinecraftAction,
  db: Db,
  deps: MinecraftDeps,
): Promise<DeploymentView> {
  const docker = deps.docker === undefined ? safeDocker() : deps.docker;
  if (!docker) {
    throw new ServiceError(502, "Home can't reach Docker right now.", { code: "docker_unreachable" });
  }
  let containers: ContainerSummary[];
  try {
    containers = await docker.listContainers();
  } catch (err) {
    throw new ServiceError(502, "Home can't reach Docker right now.", {
      code: "docker_unreachable",
      hint: err instanceof Error ? err.message : undefined,
    });
  }
  const mine = stackContainers(stack, containers);
  if (mine.length === 0) {
    throw new ServiceError(409, `${stack.name} has no containers anymore.`, {
      code: "no_containers",
      hint: "Its container may have been removed or renamed — check Docker, then adopt it again or delete this record.",
    });
  }
  const failures: string[] = [];
  for (const c of mine) {
    try {
      await docker[action](c.id);
    } catch (err) {
      failures.push(`${c.name}: ${err instanceof Error ? err.message : "Docker request failed"}`);
    }
  }
  const ok = failures.length === 0;
  const now = new Date();
  const row: Deployment = {
    id: randomUUID(),
    stackId: stack.id,
    status: ok ? "success" : "failed",
    trigger: "manual",
    commitSha: null,
    commitMessage: null,
    summary: `${ACTION_VERB[action]} ${mine.map((c) => c.name).join(", ")}${ok ? "" : ` (${failures.length} failed)`}`,
    startedAt: now,
    finishedAt: now,
    error: ok ? null : serializeDeploymentError({ code: "container_action_failed", message: failures[0] }),
    logPath: null,
  };
  await db.insert(deployments).values(row);
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: `minecraft.server.${action}`,
      target: stack.name,
      details: { stackId: stack.id, containers: mine.map((c) => c.name), direct: true, failures: failures.length },
    },
    db,
  );
  if (!ok) {
    throw new ServiceError(502, `Docker couldn't ${action} ${stack.name}.`, {
      code: "container_action_failed",
      hint: failures[0],
    });
  }
  return toDeploymentView(row);
}

export async function startMinecraftServer(id: string, deps: MinecraftDeps = {}): Promise<DeploymentView> {
  return runMinecraftAction(id, "start", deps);
}

export async function stopMinecraftServer(id: string, deps: MinecraftDeps = {}): Promise<DeploymentView> {
  return runMinecraftAction(id, "stop", deps);
}

export async function restartMinecraftServer(id: string, deps: MinecraftDeps = {}): Promise<DeploymentView> {
  return runMinecraftAction(id, "restart", deps);
}

// ---------------------------------------------------------------------------
// Detect + adopt — servers Home didn't create (Dokploy apps, compose projects)
// ---------------------------------------------------------------------------

/**
 * Env vars that strongly suggest a Minecraft server when neither the image
 * nor its ports do (a bare `eclipse-temurin` java container, for instance).
 */
const MINECRAFT_ENV_KEYS = [
  "EULA",
  "MOTD",
  "TYPE",
  "ENABLE_RCON",
  "RCON_PASSWORD",
  "MAX_PLAYERS",
  "ONLINE_MODE",
  "LEVEL_NAME",
  "DIFFICULTY",
  "OPS",
  "WHITELIST",
  "SEED",
  "MODE",
  "ICON",
  "SERVER_NAME",
] as const;

/** Cap on `docker inspect` calls per scan — image/port signals never need it. */
const MAX_CANDIDATE_INSPECTS = 20;

/**
 * Command-line signal for servers with no env vars — e.g. a bare java image
 * running `java … -jar server.jar` (custom eggs, Dokploy apps). Matches the
 * common server jar names; `server.jar` covers everything else.
 */
const MINECRAFT_CMD_RE =
  /(?:^|[\s/"'=-])(server|paper|purpur|forge[\w.-]*|fabric[\w.-]*|quilt[\w.-]*|velocity[\w.-]*|waterfall[\w.-]*|bungeecord[\w.-]*|mohist|magma|arclight|catserver|spigot|craftbukkit|paperclip|folia|leaf|pufferfish)[\w.-]*\.jar/i;

/**
 * Scan Docker for workloads that look like Minecraft servers and aren't owned
 * by a stack yet (a stack claims its composeProject). Signals, cheapest first:
 * image containing "minecraft" (a bedrock variant → bedrock), a game port
 * (25565 → java, 19132 → bedrock — the published port wins), then — only for
 * containers nothing matched — an inspect for Minecraft-ish env.
 *
 * Containers group by workload key (compose project label, else swarm service
 * name); a standalone container is a group of one keyed by name — exactly what
 * a `local` stack binds on adoption.
 */
export async function detectMinecraftCandidates(
  docker: DockerClient,
  opts: { db?: Db; containers?: ContainerSummary[] } = {},
): Promise<MinecraftCandidate[]> {
  const containers = opts.containers ?? (await docker.listContainers());
  const owned = new Set<string>();
  if (opts.db) {
    for (const r of await opts.db.select({ cp: stacks.composeProject }).from(stacks)) owned.add(r.cp);
  }
  const groups = new Map<string, ContainerSummary[]>();
  for (const c of containers) {
    const key = workloadKey(c) ?? c.name;
    if (owned.has(key)) continue;
    const list = groups.get(key);
    if (list) list.push(c);
    else groups.set(key, [c]);
  }

  // Image/port pass — free signals only.
  const detected = new Map<string, { primary: ContainerSummary; edition: MinecraftEdition; port: number | null; reason: string }>();
  for (const [key, members] of groups) {
    for (const c of members) {
      const img = imageEdition(c.image);
      if (img) {
        detected.set(key, { primary: c, edition: img, port: portHint(c)?.port ?? null, reason: `Image ${c.image}` });
        break;
      }
      const hint = portHint(c);
      if (hint) {
        detected.set(key, {
          primary: c,
          edition: hint.edition,
          port: hint.port,
          reason: `Port ${hint.edition === "bedrock" ? DEFAULT_PORT.bedrock : DEFAULT_PORT.java}`,
        });
        break;
      }
    }
  }

  // Inspect pass — the expensive one (one docker call per container). A large
  // stack like supabase can burn the whole cap before a Minecraft workload is
  // reached, so java-ish images inspect first; the cap still bounds the scan.
  const JAVAISH_IMAGE_RE = /java|temurin|jdk|jre|openjdk|graalvm|minecraft|paper|purpur|forge|fabric/i;
  const queue = [...groups.entries()]
    .filter(([key]) => !detected.has(key))
    .flatMap(([key, members]) => members.map((c) => ({ key, c })))
    .sort((a, b) => Number(JAVAISH_IMAGE_RE.test(b.c.image)) - Number(JAVAISH_IMAGE_RE.test(a.c.image)));

  let inspects = 0;
  for (const { key, c } of queue) {
    if (inspects >= MAX_CANDIDATE_INSPECTS || detected.has(key)) continue;
    inspects += 1;
    const info = await docker.inspectContainer(c.id).catch(() => null);
    const envKey = info?.env ? MINECRAFT_ENV_KEYS.find((k) => info.env![k] !== undefined) : undefined;
    const cmdMatch = !envKey && info?.cmd ? MINECRAFT_CMD_RE.exec(info.cmd.join(" "))?.[0] : undefined;
    if (!envKey && !cmdMatch) continue;
    const hint = portHint(c);
    detected.set(key, {
      primary: c,
      edition: imageEdition(c.image) ?? hint?.edition ?? "java",
      port: hint?.port ?? null,
      reason: envKey ? `${envKey} env` : `${cmdMatch?.trim()} command`,
    });
  }

  const out: MinecraftCandidate[] = [];
  for (const [key, members] of groups) {
    const hit = detected.get(key);
    if (!hit) continue;
    const { primary, edition, port, reason } = hit;
    out.push({
      key,
      name: key,
      composeProject: primary.composeProject ?? null,
      swarmService: primary.swarmService ?? null,
      composeConfigFile: primary.composeConfigFiles?.split(",")[0] ?? null,
      standalone: members.every((m) => workloadKey(m) === undefined),
      containerIds: members.map((m) => m.id),
      image: primary.image,
      edition,
      port,
      state: primary.state,
      reason: reason ?? "Detected",
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.name.localeCompare(b.name));
  return out;
}

export const adoptMinecraftServerSchema = z.object({
  /** Workload key from the candidates endpoint (compose project, swarm service or container name). */
  key: z.string().trim().min(1).max(200),
  /** Display name override — the workload key, sanitized, when omitted. */
  name: z.string().trim().min(1).max(60).optional(),
});

/** Derive (or validate) a display name for an adopted workload. */
function adoptedServerName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= MIN_NAME && trimmed.length <= MAX_NAME && NAME_RE.test(trimmed)) return trimmed;
  const cleaned = trimmed
    .replace(/[^A-Za-z0-9 ._-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "")
    .slice(0, MAX_NAME)
    .replace(/[^A-Za-z0-9]+$/, "");
  if (cleaned.length >= MIN_NAME) return cleaned;
  throw new ServiceError(
    400,
    `"${trimmed}" isn't usable as a server name — pass one (3–32 letters, numbers, spaces, dashes or underscores).`,
    { code: "invalid_name", field: "name" },
  );
}

/**
 * Bind an existing Docker workload to a Minecraft server record: a `local`
 * stack under the Minecraft project keyed to the workload's compose project,
 * swarm service or container name. No compose file is written and nothing is
 * deployed — the containers keep running where they are (the EULA is implied
 * accepted since the server already runs).
 *
 * When Docker reports a compose config file Home can actually read, the stack
 * points at it, so spec fields (type/version/port) come from the real file and
 * compose actions keep working. Otherwise spec is inferred from the live
 * containers, start/stop/restart run as direct container actions, and
 * rcon-dependent features degrade gracefully on non-itzg images.
 */
export async function adoptMinecraftServer(
  input: z.infer<typeof adoptMinecraftServerSchema>,
  deps: MinecraftDeps = {},
): Promise<{ server: MinecraftServer }> {
  const db = deps.db ?? getDb();
  const docker = deps.docker === undefined ? safeDocker() : deps.docker;
  if (!docker) {
    throw new ServiceError(502, "Home can't reach Docker, so it can't see the server's containers.", {
      code: "docker_unreachable",
    });
  }
  const key = input.key.trim();

  // Re-detect live so a stale UI can't bind an arbitrary workload.
  let candidates: MinecraftCandidate[];
  try {
    candidates = await detectMinecraftCandidates(docker, { db });
  } catch (err) {
    throw new ServiceError(502, "Home can't reach Docker, so it can't see the server's containers.", {
      code: "docker_unreachable",
      hint: err instanceof Error ? err.message : undefined,
    });
  }
  const candidate = candidates.find((c) => c.key === key);
  if (!candidate) {
    const claimed = await db.select({ projectId: stacks.projectId }).from(stacks).where(eq(stacks.composeProject, key)).limit(1);
    if (claimed[0]) {
      const project = await minecraftProject(db);
      if (project && claimed[0].projectId === project.id) {
        throw new ServiceError(409, `"${key}" is already a Minecraft server.`, { code: "already_adopted" });
      }
      throw new ServiceError(409, `"${key}" already belongs to another project in Home.`, {
        code: "stack_conflict",
        hint: "Stacks can't live in two projects — manage it there, or delete that stack first.",
      });
    }
    throw new ServiceError(404, `Nothing named "${key}" looks like a Minecraft server right now.`, {
      code: "candidate_not_found",
      hint: "Refresh the detected list — the container may have stopped or been adopted already.",
    });
  }

  const name = adoptedServerName(input.name ?? candidate.name);
  const { project } = await ensureMinecraftProject(deps);

  // The recorded compose file is a host path — adopt it only when Home can
  // actually read and parse it (Home in a container usually can't).
  let composePath: string | undefined;
  if (candidate.composeConfigFile) {
    const readable = await inspectComposeFile(candidate.composeConfigFile)
      .then(() => true)
      .catch(() => false);
    if (readable) composePath = candidate.composeConfigFile;
  }

  const stack = await createStack(
    project.id,
    { source: "local", name, composeProject: key, ...(composePath ? { composePath } : {}) },
    { db: deps.db, dataDir: deps.dataDir, docker, userId: deps.userId },
  );
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "minecraft.server.adopt",
      target: name,
      details: {
        stackId: stack.id,
        key,
        standalone: candidate.standalone,
        composePath: composePath ?? null,
        containers: candidate.containerIds.length,
        edition: candidate.edition,
        port: candidate.port,
      },
    },
    db,
  );
  const containers = await docker.listContainers().catch(() => [] as ContainerSummary[]);
  return { server: await toServerView(stack, containers, false, docker) };
}

// ---------------------------------------------------------------------------
// Console (rcon)
// ---------------------------------------------------------------------------

async function runningContainerOr409(
  stack: Stack,
  docker: DockerClient | null,
  prefetched?: ContainerSummary[],
): Promise<ContainerSummary> {
  if (!docker) {
    throw new ServiceError(502, "Home can't reach Docker right now.", { code: "docker_unreachable" });
  }
  let containers: ContainerSummary[] = prefetched ?? [];
  if (!prefetched) {
    try {
      containers = await docker.listContainers();
    } catch (err) {
      throw new ServiceError(502, "Home can't reach Docker right now.", {
        code: "docker_unreachable",
        hint: err instanceof Error ? err.message : undefined,
      });
    }
  }
  const running = stackContainers(stack, containers).find((c) => c.state === "running");
  if (!running) {
    throw new ServiceError(409, `${stack.name} isn't running.`, {
      code: "not_running",
      hint: "Start the server first, then send commands.",
    });
  }
  return running;
}

/** Fixture console output for demo mode (the mock exec only echoes the argv). */
function demoCommandOutput(command: string, stack: Stack): string {
  const players = demoPlayers(stack.id);
  const max = 20;
  const names = players.map((p) => p.name);
  const [head, ...rest] = command.split(/\s+/);
  const args = rest.join(" ");
  switch (head.toLowerCase()) {
    case "say":
      return args ? `[Server] ${args}` : "Usage: say <message>";
    case "list":
      return `There are ${names.length} of a max of ${max} players online${names.length ? `: ${names.join(", ")}` : ""}`;
    case "seed":
      return "Seed: [-329086551829405311]";
    case "tps":
      return "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0";
    case "time":
      return rest[0] === "set" && rest[1] ? `Set the time to ${rest[1]}` : "The time is 6132";
    case "weather":
      return args ? `Set the weather to ${args}` : "Usage: weather <clear|rain|thunder>";
    case "op":
      return args ? `Made ${args} a server operator` : "Usage: op <player>";
    case "deop":
      return args ? `Made ${args} no longer a server operator` : "Usage: deop <player>";
    case "kick":
      return rest[0] ? `Kicked ${rest[0]}: Kicked by an operator` : "Usage: kick <player>";
    case "ban":
      return rest[0] ? `Banned ${rest[0]}: Banned by an operator` : "Usage: ban <player>";
    case "pardon":
      return rest[0] ? `Unbanned ${rest[0]}` : "Usage: pardon <player>";
    case "difficulty":
      return args ? `The difficulty has been set to ${args.toUpperCase()}` : "Usage: difficulty <peaceful|easy|normal|hard>";
    case "gamemode":
      return args ? `Set game mode` : "Usage: gamemode <mode> [player]";
    case "whitelist":
      return `There are ${names.length} whitelisted players${names.length ? `: ${names.join(", ")}` : ""}`;
    case "save-all":
      return "Saved the game";
    case "help":
      return [
        "list — players online",
        "say <message> — broadcast to chat",
        "op <player> / deop <player> — operators",
        "gamemode <mode> <player> — change a player's mode",
        "time set <value>, weather <type>, difficulty <level>",
        "save-all — flush the world to disk",
      ].join("\n");
    default:
      return `[Server] Unknown or incomplete command: ${command}. Type "help" for a list of commands.`;
  }
}

/**
 * Validate the command, then run `rcon-cli <command>` inside the running
 * server container. A leading `/` is stripped; `;`, backslashes, backticks and
 * newlines are refused so only one command ever reaches the console. Demo mode
 * returns fixture output.
 */
export async function sendMinecraftCommand(id: string, raw: string, deps: MinecraftDeps = {}): Promise<string> {
  const db = deps.db ?? getDb();
  const command = cleanMinecraftCommand(raw);
  const { stack } = await minecraftStackOr404(id, db);
  const docker = deps.docker === undefined ? safeDocker() : deps.docker;
  const containers = docker ? await docker.listContainers().catch(() => []) : [];
  const spec = await specFor(stack, stackContainers(stack, containers), docker);
  if (spec.edition === "bedrock") {
    throw new ServiceError(400, "Bedrock servers don't have a console.", {
      code: "bedrock_console",
      hint: "Bedrock has no rcon — only Java servers accept commands from Home.",
    });
  }
  const container = await runningContainerOr409(stack, docker, containers);

  if (docker!.mode === "demo") {
    // Make `stop` behave like the real console would.
    let output: string;
    if (command.toLowerCase() === "stop") {
      await docker!.stop(container.id).catch(() => undefined);
      output = "Stopping the server";
    } else {
      output = demoCommandOutput(command, stack);
    }
    await writeAudit(
      { userId: deps.userId ?? null, action: "minecraft.command", target: stack.name, details: { stackId: stack.id, command } },
      db,
    );
    return output;
  }

  // Panel-style console: write the command to the container's stdin over
  // `docker attach` — works on any Java image (tty + stdin_open), no rcon.
  // Falls back to `rcon-cli` for stdin-less containers that happen to run itzg.
  const inspect = await docker!.inspectContainer(container.id).catch(() => null);
  if (inspect?.tty === true && inspect.openStdin === true) {
    const since = Math.floor(Date.now() / 1000) - 2;
    await docker!.sendInput(container.id, `${command}\n`);
    // The reply lands in the log stream the console already polls — give the
    // server a beat to emit it, then surface the freshest lines as output.
    await new Promise((r) => setTimeout(r, 700));
    const lines = await docker!.logs(container.id, { tail: 60, since }).catch(() => []);
    await writeAudit(
      { userId: deps.userId ?? null, action: "minecraft.command", target: stack.name, details: { stackId: stack.id, command } },
      db,
    );
    const text = lines.map((l) => stripAnsi(l.text)).join("\n").trimEnd();
    return text || "Sent to the server console.";
  }
  const res = await docker!.execInContainer(container.id, ["rcon-cli", command], { timeoutMs: 15_000 });
  if (res.exitCode !== 0 && !res.output.trim()) {
    throw new ServiceError(502, "The server didn't answer the command.", {
      code: "rcon_failed",
      hint: "This container doesn't accept console input (no stdin) — enable rcon to send commands.",
    });
  }
  await writeAudit(
    { userId: deps.userId ?? null, action: "minecraft.command", target: stack.name, details: { stackId: stack.id, command } },
    db,
  );
  return res.output.trimEnd();
}

/** Player list: rcon `list` parsed for Java, fixture players in demo, empty for Bedrock/stopped. */
export async function listMinecraftPlayers(id: string, deps: MinecraftDeps = {}): Promise<Player[]> {
  const db = deps.db ?? getDb();
  const { stack } = await minecraftStackOr404(id, db);
  const docker = deps.docker === undefined ? safeDocker() : deps.docker;
  if (!docker) return [];
  let containers: ContainerSummary[] = [];
  try {
    containers = await docker.listContainers();
  } catch {
    return [];
  }
  const mine = stackContainers(stack, containers);
  const spec = await specFor(stack, mine, docker);
  const running = mine.find((c) => c.state === "running");
  if (!running) return [];

  if (docker.mode === "demo") return demoPlayers(stack.id);
  if (spec.edition === "bedrock") return [];
  try {
    // Stdin first (any Java image): send `list`, then read the reply out of the
    // fresh log lines. Falls back to rcon-cli on stdin-less itzg containers.
    const inspect = await docker.inspectContainer(running.id).catch(() => null);
    if (inspect?.tty === true && inspect.openStdin === true) {
      const since = Math.floor(Date.now() / 1000) - 2;
      await docker.sendInput(running.id, "list\n");
      await new Promise((r) => setTimeout(r, 900));
      const lines = await docker.logs(running.id, { tail: 80, since }).catch(() => []);
      for (let i = lines.length - 1; i >= 0; i--) {
        const parsed = parsePlayerList(stripAnsi(lines[i].text));
        if (parsed) return parsed.names.map((name) => ({ name, uuid: "", online: true, op: false }));
      }
      return [];
    }
    const res = await docker.execInContainer(running.id, ["rcon-cli", "list"], { timeoutMs: 5_000 });
    const parsed = parsePlayerList(res.output);
    if (!parsed) return [];
    return parsed.names.map((name) => ({ name, uuid: "", online: true, op: false }));
  } catch {
    return [];
  }
}

/** World backup: reuse the backups engine on the stack's volumes + managed files. */
export async function backupMinecraftServer(id: string, deps: MinecraftDeps = {}): Promise<MinecraftBackup> {
  const db = deps.db ?? getDb();
  const { stack, project } = await minecraftStackOr404(id, db);
  const view = await createBackup(
    project.id,
    { stackId: stack.id, volumes: "all", includeFiles: true, stopContainers: false },
    { db, dataDir: deps.dataDir, userId: deps.userId, docker: deps.docker ?? undefined },
  );
  return { path: view.path ?? "", bytes: view.bytes ?? 0, createdAt: view.startedAt };
}

// ---------------------------------------------------------------------------
// Rename / delete
// ---------------------------------------------------------------------------

export const renameMinecraftServerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(MIN_NAME, `Names are at least ${MIN_NAME} characters.`)
    .max(MAX_NAME, `Names are at most ${MAX_NAME} characters.`),
});

export async function renameMinecraftServer(id: string, name: string, deps: MinecraftDeps = {}): Promise<MinecraftServer> {
  const db = deps.db ?? getDb();
  const trimmed = name.trim();
  if (trimmed.length < MIN_NAME || trimmed.length > MAX_NAME || !NAME_RE.test(trimmed)) {
    throw new ServiceError(400, "Server names are 3–32 letters, numbers, spaces, dashes or underscores — starting and ending with a letter or number.", {
      code: "invalid_name",
      field: "name",
    });
  }
  const { stack } = await minecraftStackOr404(id, db);
  await updateStack(stack.id, { name: trimmed }, { db, userId: deps.userId });
  return getMinecraftServer(id, deps);
}

// ---------------------------------------------------------------------------
// Startup settings — JVM env (itzg) and the compose command (plain java)
// ---------------------------------------------------------------------------

export const updateMinecraftServerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(MIN_NAME, `Names are at least ${MIN_NAME} characters.`)
    .max(MAX_NAME, `Names are at most ${MAX_NAME} characters.`)
    .optional(),
  /** itzg JVM_OPTS — arbitrary JVM flags ("-Xms2G -XX:+UseG1GC" or mcflags output). Empty clears it. */
  jvmOpts: z.string().max(4000).optional(),
  /** itzg USE_AIKAR_FLAGS — ship Aikar's flags from the image instead of hand-rolled opts. */
  aikarFlags: z.boolean().optional(),
  /** The compose `command:` line — adopted servers that run plain java + server.jar. Empty removes it. */
  command: z.string().max(4000).optional(),
  /** Redeploy after saving so the new startup takes effect (recreates the container). */
  apply: z.boolean().optional(),
});

type StartupPatch = Pick<z.infer<typeof updateMinecraftServerSchema>, "jvmOpts" | "aikarFlags" | "command">;

/**
 * Rewrite JVM/startup knobs inside the server's compose file, preserving
 * comments via a YAML document round-trip. itzg images take env knobs
 * (JVM_OPTS / USE_AIKAR_FLAGS); adopted plain-java servers take `command:`.
 */
async function patchServerCompose(stack: Stack, patch: StartupPatch): Promise<void> {
  if (!stack.composePath) {
    throw new ServiceError(400, "This server has no compose file to edit.", {
      code: "no_compose_file",
      hint: "Adopt the server with its compose path, or edit the container's startup in Docker.",
    });
  }
  const text = await fs.readFile(stack.composePath, "utf8").catch((err) => {
    throw new ServiceError(404, "The server's compose file can't be read.", {
      code: "file_missing",
      hint: (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ? `Missing: ${stack.composePath}` : undefined,
    });
  });
  const parsed = parseCompose(text);
  if (!parsed.ok || parsed.model.services.length === 0) {
    throw new ServiceError(400, "The compose file isn't valid — edit it in the compose editor first.", {
      code: "invalid_compose",
      hint: parsed.ok ? undefined : parsed.error.message,
    });
  }
  const svcName = parsed.model.services[0].name;
  const doc = parseDocument(text);
  const envPath = ["services", svcName, "environment"];
  const envNode = doc.getIn(envPath, true);
  if (envNode !== undefined && !isMap(envNode)) {
    throw new ServiceError(400, "This compose declares environment as a list, not a map.", {
      code: "invalid_compose",
      hint: "Edit JVM_OPTS in the compose editor instead.",
    });
  }
  const setEnv = (key: string, value: string | null) => {
    if (envNode === undefined) doc.setIn(envPath, new YAMLMap());
    if (value === null) doc.deleteIn([...envPath, key]);
    else doc.setIn([...envPath, key], value);
  };
  if (patch.jvmOpts !== undefined) setEnv("JVM_OPTS", patch.jvmOpts.trim() || null);
  if (patch.aikarFlags !== undefined) setEnv("USE_AIKAR_FLAGS", patch.aikarFlags ? "true" : null);
  if (patch.command !== undefined) {
    const cmd = patch.command.trim();
    if (cmd) doc.setIn(["services", svcName, "command"], cmd);
    else doc.deleteIn(["services", svcName, "command"]);
  }
  const out = doc.toString();
  try {
    await fs.copyFile(stack.composePath, `${stack.composePath}.bak`).catch(() => undefined);
    await fs.writeFile(stack.composePath, out, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      throw new ServiceError(403, "The compose file is read-only from inside Home.", {
        code: "permission_denied",
        hint: "Mount its folder read-write (e.g. drop :ro on the /etc/dokploy volume) to edit startup settings.",
      });
    }
    throw err;
  }
}

/**
 * Rename and/or update startup settings. Compose edits are written to disk;
 * `apply: true` enqueues an `up` deployment so the container is recreated.
 */
export async function updateMinecraftServer(
  id: string,
  patch: z.infer<typeof updateMinecraftServerSchema>,
  deps: MinecraftDeps = {},
): Promise<{ server: MinecraftServer; deployment: DeploymentView | null }> {
  const db = deps.db ?? getDb();
  const { stack } = await minecraftStackOr404(id, db);
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (trimmed.length < MIN_NAME || trimmed.length > MAX_NAME || !NAME_RE.test(trimmed)) {
      throw new ServiceError(400, "Server names are 3–32 letters, numbers, spaces, dashes or underscores — starting and ending with a letter or number.", {
        code: "invalid_name",
        field: "name",
      });
    }
    if (trimmed !== stack.name) await updateStack(stack.id, { name: trimmed }, { db, userId: deps.userId });
  }
  const startup: StartupPatch = {
    ...(patch.jvmOpts !== undefined ? { jvmOpts: patch.jvmOpts } : {}),
    ...(patch.aikarFlags !== undefined ? { aikarFlags: patch.aikarFlags } : {}),
    ...(patch.command !== undefined ? { command: patch.command } : {}),
  };
  let deployment: DeploymentView | null = null;
  if (startup.jvmOpts !== undefined || startup.aikarFlags !== undefined || startup.command !== undefined) {
    await patchServerCompose(stack, startup);
    await writeAudit(
      { userId: deps.userId ?? null, action: "stack.compose.update", target: stack.name, details: { id: stack.id, keys: Object.keys(startup) } },
      db,
    );
    if (patch.apply === true) {
      deployment = toDeploymentView(await enqueueDeployment({ stackId: stack.id, trigger: "manual", action: "up" }));
    }
  }
  return { server: await getMinecraftServer(id, deps), deployment };
}

/** Remove the server's stack (containers optional); managed files are deleted with it. */
export async function deleteMinecraftServer(
  id: string,
  opts: { down?: boolean; removeVolumes?: boolean },
  deps: MinecraftDeps = {},
): Promise<{ removedFiles: boolean }> {
  const db = deps.db ?? getDb();
  const { stack } = await minecraftStackOr404(id, db);
  return deleteStack(stack.id, opts, {
    db,
    dataDir: deps.dataDir,
    docker: deps.docker,
    runner: deps.runner,
    userId: deps.userId,
  });
}

// ---------------------------------------------------------------------------
// Server files — everything lives under <stackDir>/data (./data bind mount)
// ---------------------------------------------------------------------------

/** `<dataDir>/projects/<project-slug>/<stack-slug>/data` — the container's /data. */
export function serverDataDir(stack: Stack, project: Pick<Project, "slug">, root?: string): string {
  return path.join(managedStackDir(project.slug, stack.slug, root), "data");
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Resolve a data-dir-relative path; throws when it escapes the server dir. */
export function resolveServerDataPath(dir: string, rel: string): string {
  const cleaned = safePackPath(rel);
  if (!cleaned) {
    throw new ServiceError(400, `"${rel}" isn't a path inside the server's data folder.`, {
      code: "invalid_path",
      field: "path",
    });
  }
  const abs = path.resolve(dir, cleaned);
  if (!isInside(abs, dir)) {
    throw new ServiceError(400, `"${rel}" isn't a path inside the server's data folder.`, {
      code: "invalid_path",
      field: "path",
    });
  }
  return abs;
}

/** Write a file under the server's data dir (creates parents). Returns the data-relative path. */
async function writeServerFile(stack: Stack, project: Project, rel: string, data: Buffer, deps: MinecraftDeps): Promise<string> {
  if (!stack.managed) {
    // Adopted servers keep their data in a compose volume — reach it through
    // the Files API's volume mounts instead of a managed stack dir.
    const cleaned = safePackPath(rel);
    if (!cleaned) {
      throw new ServiceError(400, `"${rel}" isn't a path inside the server's data folder.`, {
        code: "invalid_path",
        field: "path",
      });
    }
    const spec = await specFor(stack, undefined, deps.docker === undefined ? safeDocker() : deps.docker);
    const seg = spec.serverDir?.split("/").filter(Boolean).pop();
    if (!seg) {
      throw new ServiceError(400, "This server's data folder can't be located in its compose file.", {
        code: "no_files",
        hint: "Point the stack's compose file at the server's data volume first.",
      });
    }
    const target = `volumes/${seg}/${cleaned}`;
    await writeFile(
      { stack: stack.id },
      target,
      data,
      { db: deps.db, docker: deps.docker ?? undefined, dataDir: deps.dataDir },
    );
    return cleaned;
  }
  const dir = serverDataDir(stack, project, deps.dataDir);
  const abs = resolveServerDataPath(dir, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, data);
  return path.relative(dir, abs).split(path.sep).join("/");
}

// ---------------------------------------------------------------------------
// Mods — Modrinth search + install into data/mods or data/plugins
// ---------------------------------------------------------------------------

export type { ModHit, ModSearchResult, PackFileView, PackPreview, PackSuggestion, ResolvedModFile };
export type { MrpackIndexFile };

export const installModSchema = z.object({
  projectId: z.string().trim().min(1, "Pick a project.").max(200),
  /** Pin a specific Modrinth version id; omitted → newest compatible. */
  versionId: z.string().trim().max(200).optional(),
});

/** Where this server type keeps its add-ons; null when it can't run any. */
function modDirFor(spec: ServerSpec): { kind: ModKind; dir: "mods" | "plugins" } | null {
  if (spec.edition === "bedrock" || spec.type === "vanilla" || spec.type === "bedrock") return null;
  return spec.type === "paper" || spec.type === "purpur" ? { kind: "plugin", dir: "plugins" } : { kind: "mod", dir: "mods" };
}

function modsUnsupportedError(spec: ServerSpec): ServiceError {
  return spec.edition === "bedrock"
    ? new ServiceError(400, "Bedrock servers can't install Modrinth mods or plugins.", {
        code: "unsupported_type",
        hint: "Mods are a Java-edition feature.",
      })
    : new ServiceError(400, "Vanilla servers can't run mods or plugins.", {
        code: "unsupported_type",
        hint: "Recreate the server as Paper, Purpur, Fabric or Forge to use mods.",
      });
}

/**
 * The Modrinth game-version filter for a server: the pinned VERSION, or the
 * newest released Minecraft version when the server runs "latest" — so mods
 * auto-resolve to something that actually loads.
 */
async function modGameVersion(spec: ServerSpec, deps: MinecraftDeps): Promise<string | undefined> {
  if (spec.version !== "latest") return spec.version;
  return (await latestGameVersion(deps.modrinth)) ?? undefined;
}

export async function searchServerMods(
  id: string,
  query: string,
  opts: { limit?: number; offset?: number } = {},
  deps: MinecraftDeps = {},
): Promise<ModSearchResult> {
  const db = deps.db ?? getDb();
  const { stack } = await minecraftStackOr404(id, db);
  const spec = await specFor(stack, undefined, deps.docker === undefined ? safeDocker() : deps.docker);
  const cfg = modDirFor(spec);
  if (!cfg) throw modsUnsupportedError(spec);
  return searchModrinth(
    {
      query,
      kind: cfg.kind,
      loaders: loadersForServerType(spec.type)?.loaders,
      gameVersion: await modGameVersion(spec, deps),
      limit: opts.limit ?? 20,
      offset: opts.offset ?? 0,
    },
    deps.modrinth,
  );
}

/** The project's compatible versions for the picker, scoped like installs are. */
export async function listServerModVersions(id: string, projectId: string, deps: MinecraftDeps = {}) {
  const db = deps.db ?? getDb();
  const { stack } = await minecraftStackOr404(id, db);
  const spec = await specFor(stack, undefined, deps.docker === undefined ? safeDocker() : deps.docker);
  const cfg = modDirFor(spec);
  if (!cfg) throw modsUnsupportedError(spec);
  const versions = await listModVersions(
    projectId,
    {
      kind: cfg.kind,
      loaders: loadersForServerType(spec.type)!.loaders,
      gameVersion: await modGameVersion(spec, deps),
    },
    deps.modrinth,
  );
  return { versions };
}

/** Install a Modrinth project's file into mods/ or plugins/ — newest compatible, or a pinned `versionId`. */
export async function installServerMod(id: string, projectId: string, opts: { versionId?: string } = {}, deps: MinecraftDeps = {}) {
  const db = deps.db ?? getDb();
  const { stack, project } = await minecraftStackOr404(id, db);
  const spec = await specFor(stack, undefined, deps.docker === undefined ? safeDocker() : deps.docker);
  const cfg = modDirFor(spec);
  if (!cfg) throw modsUnsupportedError(spec);
  const file = await fetchModFile(
    projectId,
    {
      kind: cfg.kind,
      loaders: loadersForServerType(spec.type)!.loaders,
      gameVersion: await modGameVersion(spec, deps),
      ...(opts.versionId ? { versionId: opts.versionId } : {}),
    },
    deps.modrinth,
  );
  const fileName = path.basename(file.fileName.replace(/\\/g, "/"));
  const rel = `${cfg.dir}/${fileName}`;
  await writeServerFile(stack, project, rel, file.data, deps);
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "minecraft.mod.install",
      target: stack.name,
      details: { stackId: stack.id, projectId: file.projectId, title: file.title, version: file.versionName, path: rel },
    },
    db,
  );
  return {
    installed: {
      projectId: file.projectId,
      slug: file.slug,
      title: file.title,
      versionId: file.versionId,
      versionName: file.versionName,
      fileName,
      bytes: file.bytes,
      path: rel,
      kind: cfg.kind,
    },
  };
}

// ---------------------------------------------------------------------------
// Pack import — .mrpack (Modrinth) and Prism/MMC exports
// ---------------------------------------------------------------------------

/** Pack upload cap (mrpacks carry override files inline). */
export const MAX_PACK_BYTES = 300 * 1024 * 1024;

/** Inspect an uploaded pack zip without installing anything. */
export function previewMinecraftPack(buf: Buffer): PackPreview {
  if (buf.length === 0) {
    throw new ServiceError(400, "The upload is empty.", { code: "empty_pack" });
  }
  return previewPackZip(buf);
}

export interface PackImportResult {
  kind: "mrpack" | "mmc";
  /** False for MMC exports — they only produce a new-server suggestion. */
  imported: boolean;
  installed: number;
  skipped: { path: string; reason: string }[];
  failed: { path: string; reason: string }[];
  suggested?: PackPreview["suggested"];
}

async function downloadPackFile(
  url: string,
  deps: MinecraftDeps,
): Promise<Buffer> {
  const fetcher = deps.modrinth?.fetch ?? fetch;
  let res: Response;
  try {
    res = await fetcher(url, { signal: AbortSignal.timeout(deps.modrinth?.timeoutMs ?? 120_000) });
  } catch (err) {
    throw new ServiceError(502, `Couldn't download the file: ${err instanceof Error ? err.message : String(err)}`, {
      code: "download_failed",
    });
  }
  if (!res.ok) {
    throw new ServiceError(502, `The download server answered ${res.status}.`, { code: "download_failed" });
  }
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_MOD_FILE_BYTES) {
    throw new ServiceError(400, "The file is too large to install.", { code: "file_too_large" });
  }
  return data;
}

/**
 * Import a pack onto an existing server. `.mrpack` files install every
 * server-usable index entry (downloaded + checksum-verified) and the zip's
 * `overrides/` under `data/`; client-only entries are reported as skipped.
 * MMC/Prism exports can't be applied to an existing server — the result
 * carries `suggested` (type/version) for a create-new-server flow instead.
 */
export async function importMinecraftPack(id: string, buf: Buffer, deps: MinecraftDeps = {}): Promise<PackImportResult> {
  const db = deps.db ?? getDb();
  const { stack, project } = await minecraftStackOr404(id, db);
  const spec = await specFor(stack, undefined, deps.docker === undefined ? safeDocker() : deps.docker);
  if (spec.edition === "bedrock") {
    throw new ServiceError(400, "Modpacks are a Java-edition feature — this is a Bedrock server.", {
      code: "bedrock_pack",
    });
  }
  const preview = previewMinecraftPack(buf);
  if (preview.kind === "mmc") {
    return { kind: "mmc", imported: false, installed: 0, skipped: [], failed: [], suggested: preview.suggested };
  }

  // Loader check: a Fabric pack can't run on Paper/Purpur/Vanilla and vice versa.
  const entries = readZipEntries(buf);
  const indexEntry = entries.find((e) => !e.dir && e.name === "modrinth.index.json")!;
  const index = parseModrinthIndex(JSON.parse(extractZipEntry(buf, indexEntry).toString("utf8")));
  const suggested = loaderFromDependencies(index.dependencies);
  if (suggested && !serverTypesForLoader(suggested.loader).includes(spec.type)) {
    throw new ServiceError(400, `This pack is built for ${suggested.loader.replace(/-/g, " ")} servers — ${stack.name} is a ${spec.type} server.`, {
      code: "loader_mismatch",
      hint: `Create a new ${suggested.type} server (Minecraft ${suggested.version}) for this pack instead.`,
    });
  }

  const result: PackImportResult = {
    kind: "mrpack",
    imported: true,
    installed: 0,
    skipped: [],
    failed: [],
    ...(suggested ? { suggested } : {}),
  };

  // Packed overrides land under data/ verbatim.
  for (const e of entries) {
    if (e.dir || e.name === "modrinth.index.json") continue;
    if (e.name.startsWith("client-overrides/")) {
      const rel = safePackPath(e.name.slice("client-overrides/".length));
      if (rel) result.skipped.push({ path: rel, reason: "client-side only" });
      continue;
    }
    if (!e.name.startsWith("overrides/")) continue;
    const rel = safePackPath(e.name.slice("overrides/".length));
    if (!rel) continue;
    try {
      await writeServerFile(stack, project, rel, extractZipEntry(buf, e), deps);
      result.installed += 1;
    } catch (err) {
      result.failed.push({ path: rel, reason: err instanceof Error ? err.message : "Write failed." });
    }
  }

  // Index files are downloaded (first working URL wins) and checksum-verified.
  for (const f of index.files) {
    if (isClientOnlyFile(f)) {
      result.skipped.push({ path: f.path, reason: "client-side only" });
      continue;
    }
    if (f.downloads.length === 0) {
      result.failed.push({ path: f.path, reason: "The index lists no download URL." });
      continue;
    }
    if (f.bytes !== undefined && f.bytes > MAX_MOD_FILE_BYTES) {
      result.failed.push({ path: f.path, reason: "The file is too large to install." });
      continue;
    }
    let data: Buffer | null = null;
    let lastError = "The download failed.";
    for (const url of f.downloads) {
      try {
        const candidate = await downloadPackFile(url, deps);
        if (f.sha512 && createHash("sha512").update(candidate).digest("hex") !== f.sha512) {
          lastError = "Checksum mismatch.";
          continue;
        }
        if (!f.sha512 && f.sha1 && createHash("sha1").update(candidate).digest("hex") !== f.sha1) {
          lastError = "Checksum mismatch.";
          continue;
        }
        data = candidate;
        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : "The download failed.";
      }
    }
    if (data === null) {
      result.failed.push({ path: f.path, reason: lastError });
      continue;
    }
    try {
      await writeServerFile(stack, project, f.path, data, deps);
      result.installed += 1;
    } catch (err) {
      result.failed.push({ path: f.path, reason: err instanceof Error ? err.message : "Write failed." });
    }
  }

  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "minecraft.pack.import",
      target: stack.name,
      details: {
        stackId: stack.id,
        pack: index.name,
        installed: result.installed,
        skipped: result.skipped.length,
        failed: result.failed.length,
      },
    },
    db,
  );
  return result;
}

function safeDocker(): DockerClient | null {
  try {
    return getDocker();
  } catch {
    return null;
  }
}
