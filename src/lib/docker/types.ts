import type { DomainProvider, DomainStatus } from "@/lib/domains/types";

export type ContainerState =
  | "running"
  | "exited"
  | "created"
  | "paused"
  | "restarting"
  | "dead"
  | "removing";

export type ContainerHealth = "healthy" | "unhealthy" | "starting";

export interface ContainerSummary {
  id: string;
  name: string;
  image: string;
  imageId: string;
  state: ContainerState;
  status: string;
  health?: ContainerHealth;
  labels: Record<string, string>;
  createdAt: number;
  sizeRw?: number;
  composeProject?: string;
  composeService?: string;
  composeConfigFiles?: string;
  /** com.docker.swarm.service.name — set on Swarm task containers (they have no compose labels). */
  swarmService?: string;
  /** Published/exposed ports; omitted when the container has none. */
  ports?: ContainerPort[];
}

export interface ContainerPort {
  privatePort: number;
  publicPort?: number;
  type: "tcp" | "udp";
  ip?: string;
}

/**
 * Identity a stack can own: the compose project label, or the swarm service
 * name for Swarm task containers (which carry no compose labels). Task
 * names change every redeploy; the service name is stable and groups all
 * replicas.
 */
export function workloadKey(c: Pick<ContainerSummary, "composeProject" | "swarmService">): string | undefined {
  return c.composeProject ?? c.swarmService;
}

export interface ContainerStats {
  cpuPercent: number;
  memBytes: number;
  memLimitBytes: number;
}

export interface LogLine {
  ts: string;
  stream: "stdout" | "stderr";
  text: string;
}

export interface ImageInfo {
  id: string;
  repoTags: string[];
  /** `repo@sha256:…` entries the engine recorded for this image (update checks). */
  repoDigests?: string[];
  size: number;
  sharedSize: number;
  containers: number;
  createdAt: number;
}

export interface VolumeInfo {
  name: string;
  driver: string;
  mountpoint: string;
  size: number;
  refCount: number;
  labels: Record<string, string>;
  createdAt?: string;
}

export interface BuildCacheEntry {
  id: string;
  type: string;
  description: string;
  size: number;
  inUse: boolean;
  shared: boolean;
  lastUsedAt?: string;
}

export interface DiskUsage {
  images: ImageInfo[];
  containers: ContainerSummary[];
  volumes: VolumeInfo[];
  buildCache: BuildCacheEntry[];
}

export type ContainerMountType = "volume" | "bind" | "tmpfs" | "other";

/** One entry of `docker inspect` → Mounts (plus HostConfig.Tmpfs). */
export interface ContainerMount {
  type: ContainerMountType;
  /** Named volume name (type "volume" only; anonymous volumes get their generated name). */
  name?: string;
  /** Host path for binds, the volume's mountpoint for volumes, "" for tmpfs. */
  source: string;
  /** Path inside the container. */
  destination: string;
  readOnly: boolean;
  driver?: string;
}

export interface ContainerInspectInfo {
  id: string;
  name: string;
  mounts: ContainerMount[];
  /** `Config.Env` reduced to a KEY → value map (may contain secrets — server-side only). */
  env?: Record<string, string>;
  /** `Config.Entrypoint` + `Config.Cmd` — the command line, for feature detection. */
  cmd?: string[];
  /** `Config.Tty` — the container's main process has a pty (stdin writes are possible). */
  tty?: boolean;
  /** `Config.OpenStdin` — stdin stays open so `sendInput` can deliver console input. */
  openStdin?: boolean;
}

export interface DockerClient {
  readonly mode: "docker" | "demo";
  ping(): Promise<boolean>;
  listContainers(): Promise<ContainerSummary[]>;
  /** `docker inspect <id>` reduced to what the UI needs (mounts). Throws when the container is gone. */
  inspectContainer(id: string): Promise<ContainerInspectInfo>;
  getStats(id: string): Promise<ContainerStats | null>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  restart(id: string): Promise<void>;
  logs(id: string, opts: { tail: number; since?: number }): Promise<LogLine[]>;
  diskUsage(): Promise<DiskUsage>;
  removeContainer(id: string): Promise<void>;
  removeImage(id: string): Promise<void>;
  removeVolume(name: string): Promise<void>;
  /**
   * Prune the given build cache records. Reports a per-id outcome so cleanup
   * can mark individual items failed; throws only on whole-operation errors
   * (daemon unreachable, 5xx).
   */
  pruneBuildCache(ids: string[]): Promise<BuildCachePruneResult>;
}

export interface BuildCachePruneResult {
  reclaimedBytes: number;
  /** Per requested id, deduplicated; `ok: false` carries the daemon's message. */
  results: { id: string; ok: boolean; error?: string }[];
}

export type ProjectKind = "compose" | "folder";

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  kind: ProjectKind;
  composeProject: string | null;
  composePath: string | null;
  icon: string | null;
  description?: string | null;
}

export interface ProjectAssignment {
  projectId: string;
  containerName: string;
}

export type StackSourceKind = "local" | "inline" | "template" | "git";

/** Stack row as consumed by the pure grouping function. */
export interface StackRecord {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  source: StackSourceKind;
  managed: boolean;
  composeProject: string;
  composePath: string | null;
  templateId?: string | null;
  /** Used to order a project's stacks (oldest first). */
  createdAt?: Date | number | string;
}

export type DeploymentStatusKind = "queued" | "running" | "success" | "failed" | "cancelled";

export interface DeploymentBrief {
  id: string;
  status: DeploymentStatusKind;
  trigger: string;
  summary: string | null;
  /** ISO timestamps. */
  startedAt: string;
  finishedAt: string | null;
}

export type GroupStatus = "running" | "stopped" | "partial" | "degraded" | "empty";

/**
 * A stack's public address, reduced to what the home grid needs to open the app.
 * (The full admin view is DomainView in lib/domains/types.)
 */
export interface GroupDomain {
  provider: DomainProvider;
  hostname: string | null;
  hostPort: number | null;
  path: string | null;
  status: DomainStatus;
}

export interface StackSummary {
  id: string;
  name: string;
  slug: string;
  source: StackSourceKind;
  managed: boolean;
  composeProject: string;
  composePath: string | null;
  templateId: string | null;
  status: GroupStatus;
  containerCount: number;
  runningCount: number;
  latestDeployment: DeploymentBrief | null;
}

export interface ProjectGroup {
  key: string;
  projectId: string | null;
  /** Project slug (URL segment); null for auto/ungrouped groups. */
  slug: string | null;
  name: string;
  /**
   * Registered projects: "compose" when they have at least one stack, else
   * "folder". Kept for v2 UI compatibility.
   */
  kind: ProjectKind | "auto" | "ungrouped";
  /** Compat: the first (oldest) stack's compose project / path. */
  composeProject: string | null;
  composePath: string | null;
  /** v3: stacks of a registered project (empty for auto/ungrouped). */
  stacks: StackSummary[];
  /** Domains pointing at this project's stacks (empty for auto/ungrouped). */
  domains?: GroupDomain[];
  icon: string | null;
  /** Stored project description; null for auto/ungrouped groups or when unset. */
  description: string | null;
  containers: ContainerSummary[];
  status: GroupStatus;
  runningCount: number;
  total: number;
  cpuPercent: number;
  memBytes: number;
}

export type DebloatCategory =
  | "danglingImages"
  | "unusedImages"
  | "orphanedVolumes"
  | "exitedContainers"
  | "buildCache";

export interface DebloatItem {
  id: string;
  category: DebloatCategory;
  label: string;
  detail: string;
  bytes: number;
}

export interface DebloatPlan {
  categories: Record<DebloatCategory, { items: DebloatItem[]; bytes: number }>;
  totalBytes: number;
  scannedAt: string;
}

export type DebloatSelection = Partial<Record<DebloatCategory, string[]>>;

export interface CleanupItemResult {
  item: DebloatItem;
  ok: boolean;
  error?: string;
}

export interface CleanupResult {
  results: CleanupItemResult[];
  reclaimedBytes: number;
  failed: number;
}

// ---------------------------------------------------------------------------
// Domains (system containers + networks for Cloudflare Tunnel)
// Declaration-merged into DockerClient so this section stays append-only.
// ---------------------------------------------------------------------------

/** A Home-owned helper container (e.g. `home-cloudflared`). */
export interface SystemContainerSpec {
  name: string;
  image: string;
  cmd: string[];
  env?: Record<string, string>;
  labels: Record<string, string>;
  /** Default "unless-stopped". */
  restartPolicy?: "no" | "always" | "unless-stopped";
}

export interface SystemContainerResult {
  id: string;
  /** Created (or re-created because the spec changed) by this call. */
  created: boolean;
  /** Started by this call (it was stopped or new). */
  started: boolean;
}

export interface NetworkSummary {
  id: string;
  name: string;
  driver: string;
  labels: Record<string, string>;
}

export interface DockerClient {
  /**
   * Create-or-update a system container: re-created when image/cmd/env/labels
   * changed (tracked by a `home.spec-hash` label), started when stopped, image
   * pulled when missing.
   */
  ensureSystemContainer(spec: SystemContainerSpec): Promise<SystemContainerResult>;
  listNetworks(): Promise<NetworkSummary[]>;
  /** Idempotent: already connected is not an error. Throws when the network doesn't exist. */
  connectNetwork(network: string, container: string): Promise<void>;
  /** Idempotent: not connected / network gone is not an error. */
  disconnectNetwork(network: string, container: string): Promise<void>;
  /** Network names the container is attached to. Throws when the container is gone. */
  containerNetworks(id: string): Promise<string[]>;
}

// ---------------------------------------------------------------------------
// Backups (ephemeral helper containers + exec for command schedules)
// Declaration-merged into DockerClient so this section stays append-only.
// ---------------------------------------------------------------------------

export interface EphemeralMount {
  /** Volume name or absolute host path. */
  source: string;
  target: string;
  type: "volume" | "bind";
  readOnly?: boolean;
}

export interface EphemeralRunSpec {
  image: string;
  cmd: string[];
  mounts?: EphemeralMount[];
  env?: Record<string, string>;
  /** Milliseconds before the container is killed; default 5 minutes. */
  timeoutMs?: number;
}

export interface EphemeralRunResult {
  exitCode: number;
  /** Combined stdout+stderr (bounded). */
  output: string;
}

export interface ExecResult {
  exitCode: number;
  /** Combined stdout+stderr (bounded). */
  output: string;
}

export interface DockerClient {
  /**
   * `docker run --rm`: pull the image when missing, create, start, wait,
   * collect combined logs, remove. exitCode 124 marks a timeout kill.
   */
  runEphemeral(spec: EphemeralRunSpec): Promise<EphemeralRunResult>;
  /** `docker exec` in a running container; bounded combined output. */
  execInContainer(id: string, cmd: string[], opts?: { timeoutMs?: number }): Promise<ExecResult>;
  /**
   * Write `data` to the container's stdin via `docker attach` (how hosting
   * panels send console commands — no exec, no rcon). Requires `OpenStdin` —
   * check `inspectContainer().openStdin` first; throws when unavailable.
   */
  sendInput(id: string, data: string): Promise<void>;
}
