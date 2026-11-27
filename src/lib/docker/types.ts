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

export interface DockerClient {
  readonly mode: "docker" | "demo";
  ping(): Promise<boolean>;
  listContainers(): Promise<ContainerSummary[]>;
  getStats(id: string): Promise<ContainerStats | null>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  restart(id: string): Promise<void>;
  logs(id: string, opts: { tail: number; since?: number }): Promise<LogLine[]>;
  diskUsage(): Promise<DiskUsage>;
  removeContainer(id: string): Promise<void>;
  removeImage(id: string): Promise<void>;
  removeVolume(name: string): Promise<void>;
  pruneBuildCache(ids: string[]): Promise<{ reclaimedBytes: number }>;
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

export type GroupStatus = "running" | "stopped" | "partial" | "degraded" | "empty";

export interface ProjectGroup {
  key: string;
  projectId: string | null;
  name: string;
  kind: ProjectKind | "auto" | "ungrouped";
  composeProject: string | null;
  composePath: string | null;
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
