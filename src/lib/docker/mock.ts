import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseCompose } from "@/lib/compose/parse";
import type {
  BuildCacheEntry,
  BuildCachePruneResult,
  ContainerHealth,
  ContainerInspectInfo,
  ContainerMount,
  ContainerPort,
  ContainerState,
  ContainerStats,
  ContainerSummary,
  DiskUsage,
  DockerClient,
  EphemeralRunResult,
  EphemeralRunSpec,
  ExecResult,
  ImageInfo,
  LogLine,
  NetworkSummary,
  SystemContainerResult,
  SystemContainerSpec,
  VolumeInfo,
} from "./types";

const MB = 1_000_000;
const GiB = 1024 ** 3;
const MIN = 60_000;
const DAY = 86_400_000;
const BASE = Date.UTC(2024, 8, 14, 9, 30, 0);

interface MockContainer {
  id: string;
  name: string;
  image: string;
  project?: string;
  service?: string;
  state: ContainerState;
  exitCode: number;
  hasHealthcheck: boolean;
  forceHealth?: ContainerHealth;
  changedAt: number;
  createdAt: number;
  sizeRw: number;
  volumes: string[];
  cpu: number;
  mem: number;
  /** Set for containers created by the mock compose runner. */
  configFiles?: string;
  ports?: ContainerPort[];
  /** Extra labels (system containers like home-cloudflared). */
  extraLabels?: Record<string, string>;
  /** `Config.Env` values surfaced by inspectContainer (system containers get spec.env). */
  env?: Record<string, string>;
  /** `Config.Cmd` surfaced by inspectContainer (compose specs map `command:` here). */
  cmd?: string[];
}

/** Service definition handed to `upsertComposeProject` by the mock compose runner. */
export interface MockComposeService {
  name: string;
  image: string;
  containerName?: string | null;
  ports?: { published?: number; target: number; protocol: "tcp" | "udp" }[];
  /** Full docker volume names (already prefixed with the project). */
  volumes?: string[];
  healthcheck?: boolean;
  /** `command:` — surfaced via inspect as `Config.Cmd`. */
  cmd?: string[];
  /** `environment:`/`env_file` — surfaced via inspect as `Config.Env`. */
  env?: Record<string, string>;
}

export interface MockComposeResult {
  created: string[];
  recreated: string[];
  removed: string[];
}

interface MockImage {
  id: string;
  repoTags: string[];
  repoDigests: string[];
  size: number;
  sharedSize: number;
  createdAt: number;
}

interface MockVolume {
  name: string;
  driver: string;
  size: number;
  labels: Record<string, string>;
  createdAt: string;
}

interface ContainerSeed {
  name: string;
  image: string;
  project?: string;
  state?: ContainerState;
  exitCode?: number;
  health?: ContainerHealth;
  agoMin: number;
  createdDays: number;
  sizeRw: number;
  volumes?: string[];
  cpu?: number;
  memMb?: number;
}

const sha = (seed: string) => `sha256:${createHash("sha256").update(seed).digest("hex")}`;

/** `repo` part of a `repo:tag` reference, for `<repo>@sha256:…` digest entries. */
const digestNameFor = (tag: string): string => {
  const slash = tag.lastIndexOf("/");
  const colon = tag.lastIndexOf(":");
  return colon > slash ? tag.slice(0, colon) : tag;
};

const IMAGE_SEEDS: [string, number, number, number][] = [
  ["jellyfin/jellyfin:10.9.11", 1_482_300_000, 74_800_000, 40],
  ["lscr.io/linuxserver/sonarr:latest", 205_400_000, 48_200_000, 21],
  ["lscr.io/linuxserver/radarr:latest", 198_700_000, 48_200_000, 21],
  ["lscr.io/linuxserver/prowlarr:latest", 186_100_000, 48_200_000, 21],
  ["ghcr.io/immich-app/immich-server:release", 1_342_000_000, 0, 12],
  ["ghcr.io/immich-app/immich-machine-learning:release", 1_098_500_000, 0, 12],
  ["tensorchord/pgvecto-rs:pg14-v0.2.0", 412_600_000, 0, 160],
  ["redis:6.2-alpine", 30_200_000, 7_800_000, 90],
  ["ghcr.io/home-assistant/home-assistant:stable", 1_524_800_000, 0, 9],
  ["eclipse-mosquitto:2", 12_900_000, 7_800_000, 120],
  ["grafana/grafana:11.2.0", 476_300_000, 7_800_000, 55],
  ["prom/prometheus:v2.54.1", 274_100_000, 4_300_000, 60],
  ["prom/node-exporter:v1.8.2", 23_400_000, 4_300_000, 100],
  ["nextcloud:28-apache", 1_187_400_000, 77_800_000, 240],
  ["mariadb:10.11", 405_900_000, 77_800_000, 250],
  ["louislam/uptime-kuma:1", 438_500_000, 0, 70],
  ["portainer/portainer-ce:2.21.0", 301_200_000, 0, 30],
  ["traefik/whoami:latest", 6_800_000, 0, 200],
  ["hello-world:latest", 13_256, 0, 500],
  ["postgres:14", 432_700_000, 0, 300],
  ["node:18-alpine", 132_900_000, -1, 180],
  ["nextcloud:27", 1_204_600_000, 412_300_000, 400],
];

const DANGLING_SEEDS: [string, number, number, number][] = [
  ["dangling-immich-server-v1.112", 1_296_400_000, 512_000_000, 45],
  ["dangling-homeassistant-2024.8", 1_498_000_000, 1_120_000_000, 38],
  ["dangling-grafana-11.1", 468_900_000, -1, 70],
];

const CONTAINER_SEEDS: ContainerSeed[] = [
  { name: "jellyfin", project: "media", image: "jellyfin/jellyfin:10.9.11", agoMin: 3 * 60 + 12, createdDays: 40, sizeRw: 38 * MB, volumes: ["media_jellyfin_config"], cpu: 6.4, memMb: 812 },
  { name: "sonarr", project: "media", image: "lscr.io/linuxserver/sonarr:latest", agoMin: 3 * 60 + 12, createdDays: 21, sizeRw: 14 * MB, volumes: ["media_sonarr_config"], cpu: 1.2, memMb: 286 },
  { name: "radarr", project: "media", image: "lscr.io/linuxserver/radarr:latest", agoMin: 3 * 60 + 11, createdDays: 21, sizeRw: 13 * MB, volumes: ["media_radarr_config"], cpu: 1.1, memMb: 264 },
  { name: "prowlarr", project: "media", image: "lscr.io/linuxserver/prowlarr:latest", agoMin: 3 * 60 + 11, createdDays: 21, sizeRw: 9 * MB, volumes: ["media_prowlarr_config"], cpu: 0.4, memMb: 158 },
  { name: "immich-server", project: "immich", image: "ghcr.io/immich-app/immich-server:release", health: "healthy", agoMin: 2 * DAY / MIN, createdDays: 12, sizeRw: 22 * MB, volumes: ["immich_upload"], cpu: 3.8, memMb: 1_140 },
  { name: "immich-machine-learning", project: "immich", image: "ghcr.io/immich-app/immich-machine-learning:release", state: "exited", exitCode: 137, agoMin: 2 * 60 + 5, createdDays: 12, sizeRw: 480 * MB, volumes: ["immich_model-cache"] },
  { name: "immich-postgres", project: "immich", image: "tensorchord/pgvecto-rs:pg14-v0.2.0", agoMin: 2 * DAY / MIN, createdDays: 12, sizeRw: 63 * MB, volumes: ["immich_pgdata"], cpu: 0.9, memMb: 214 },
  { name: "immich-redis", project: "immich", image: "redis:6.2-alpine", agoMin: 2 * DAY / MIN, createdDays: 12, sizeRw: 1 * MB, cpu: 0.3, memMb: 12 },
  { name: "homeassistant", project: "home-assistant", image: "ghcr.io/home-assistant/home-assistant:stable", health: "healthy", agoMin: 6 * DAY / MIN, createdDays: 9, sizeRw: 41 * MB, volumes: ["home-assistant_config"], cpu: 2.7, memMb: 524 },
  { name: "mosquitto", project: "home-assistant", image: "eclipse-mosquitto:2", agoMin: 6 * DAY / MIN, createdDays: 9, sizeRw: 1 * MB, volumes: ["home-assistant_mosquitto_data"], cpu: 0.1, memMb: 6 },
  { name: "grafana", project: "monitoring", image: "grafana/grafana:11.2.0", agoMin: 26 * 60, createdDays: 55, sizeRw: 19 * MB, volumes: ["monitoring_grafana_data"], cpu: 0.8, memMb: 118 },
  { name: "prometheus", project: "monitoring", image: "prom/prometheus:v2.54.1", state: "restarting", exitCode: 2, agoMin: 1, createdDays: 55, sizeRw: 3 * MB, volumes: ["monitoring_prometheus_data"] },
  { name: "node-exporter", project: "monitoring", image: "prom/node-exporter:v1.8.2", agoMin: 26 * 60, createdDays: 55, sizeRw: 0, cpu: 0.2, memMb: 18 },
  { name: "nextcloud", project: "old-nextcloud", image: "nextcloud:28-apache", state: "exited", exitCode: 0, agoMin: 47 * DAY / MIN, createdDays: 200, sizeRw: 312 * MB, volumes: ["old-nextcloud_html"] },
  { name: "nextcloud-db", project: "old-nextcloud", image: "mariadb:10.11", state: "exited", exitCode: 0, agoMin: 47 * DAY / MIN, createdDays: 200, sizeRw: 96 * MB, volumes: ["old-nextcloud_db"] },
  { name: "uptime-kuma", image: "louislam/uptime-kuma:1", agoMin: 9 * DAY / MIN, createdDays: 70, sizeRw: 27 * MB, volumes: ["uptime-kuma"], cpu: 1.6, memMb: 132 },
  { name: "portainer", image: "portainer/portainer-ce:2.21.0", agoMin: 9 * DAY / MIN, createdDays: 30, sizeRw: 2 * MB, volumes: ["portainer_data"], cpu: 0.2, memMb: 34 },
  { name: "whoami-test", image: "traefik/whoami:latest", state: "exited", exitCode: 2, agoMin: 18 * DAY / MIN, createdDays: 18, sizeRw: 12 * MB },
  { name: "hello-world", image: "hello-world:latest", state: "created", agoMin: 33 * DAY / MIN, createdDays: 33, sizeRw: 12 * MB + 400_000 },
];

const VOLUME_SEEDS: [string, number, Record<string, string>?][] = [
  ["media_jellyfin_config", 1_840 * MB, { "com.docker.compose.project": "media" }],
  ["media_sonarr_config", 212 * MB, { "com.docker.compose.project": "media" }],
  ["media_radarr_config", 198 * MB, { "com.docker.compose.project": "media" }],
  ["media_prowlarr_config", 46 * MB, { "com.docker.compose.project": "media" }],
  ["immich_upload", 48_200 * MB, { "com.docker.compose.project": "immich" }],
  ["immich_model-cache", 2_710 * MB, { "com.docker.compose.project": "immich" }],
  ["immich_pgdata", 1_060 * MB, { "com.docker.compose.project": "immich" }],
  ["home-assistant_config", 386 * MB, { "com.docker.compose.project": "home-assistant" }],
  ["home-assistant_mosquitto_data", 2 * MB, { "com.docker.compose.project": "home-assistant" }],
  ["monitoring_grafana_data", 74 * MB, { "com.docker.compose.project": "monitoring" }],
  ["monitoring_prometheus_data", 3_420 * MB, { "com.docker.compose.project": "monitoring" }],
  ["old-nextcloud_html", 912 * MB, { "com.docker.compose.project": "old-nextcloud" }],
  ["old-nextcloud_db", 268 * MB, { "com.docker.compose.project": "old-nextcloud" }],
  ["uptime-kuma", 58 * MB],
  ["portainer_data", 4 * MB],
  ["jellyfin_cache_old", 1_234 * MB],
  ["plex_config", 402 * MB, { "com.docker.compose.project": "plex" }],
  ["3f6c1a9e0b2d4c7f8e5a6b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e", -1, { "com.docker.volume.anonymous": "" }],
];

/**
 * Mount targets for seeded volumes, used by `inspectContainer` when the demo
 * compose file can't be read (fresh data dir in tests, non-compose containers).
 */
const SEED_VOLUME_TARGETS: Record<string, string> = {
  media_jellyfin_config: "/config",
  media_sonarr_config: "/config",
  media_radarr_config: "/config",
  media_prowlarr_config: "/config",
  immich_upload: "/data",
  "immich_model-cache": "/cache",
  immich_pgdata: "/var/lib/postgresql/data",
  "home-assistant_config": "/config",
  "home-assistant_mosquitto_data": "/mosquitto/data",
  monitoring_grafana_data: "/var/lib/grafana",
  monitoring_prometheus_data: "/prometheus",
  "old-nextcloud_html": "/var/www/html",
  "old-nextcloud_db": "/var/lib/mysql",
  "uptime-kuma": "/app/data",
  portainer_data: "/data",
};

/** Bind mounts of seeded containers (fallback when no compose file describes them). */
const SEED_BINDS: Record<string, { source: string; target: string; readOnly?: boolean }[]> = {
  jellyfin: [{ source: "/media", target: "/media", readOnly: true }],
  homeassistant: [{ source: "/etc/localtime", target: "/etc/localtime", readOnly: true }],
  portainer: [{ source: "/var/run/docker.sock", target: "/var/run/docker.sock" }],
  "node-exporter": [{ source: "/", target: "/host", readOnly: true }],
};

const BUILD_CACHE_SEEDS: BuildCacheEntry[] = [
  { id: "k4yh2m8q1x0w9v7c3b5n6z1a2", type: "regular", description: "mount / from exec /bin/sh -c npm ci", size: 684 * MB, inUse: false, shared: false, lastUsedAt: "2024-09-02T18:11:40Z" },
  { id: "p9d3f7g1h5j2k8l4m6n0b2v8c", type: "exec.cachemount", description: "mount /root/.npm from exec /bin/sh -c npm ci", size: 312 * MB, inUse: false, shared: true, lastUsedAt: "2024-09-02T18:11:40Z" },
  { id: "r2t6y0u4i8o1p5a9s3d7f1g5h", type: "source.local", description: "local source for context", size: 48 * MB, inUse: true, shared: false, lastUsedAt: "2024-09-13T21:04:12Z" },
  { id: "w8e2r6t0y4u8i2o6p0a4s8d2f", type: "regular", description: "pulled from docker.io/library/node:18-alpine", size: 133 * MB, inUse: false, shared: true, lastUsedAt: "2024-08-21T10:42:03Z" },
  { id: "z5x9c3v7b1n5m9q3w7e1r5t9y", type: "frontend", description: "docker/dockerfile:1.7", size: 21 * MB, inUse: true, shared: false, lastUsedAt: "2024-09-13T21:04:10Z" },
  { id: "j7h1g5f9d3s7a1q5w9e3r7t1y", type: "regular", description: "mount / from exec /bin/sh -c go build -o /out/app ./cmd/app", size: 246 * MB, inUse: false, shared: false, lastUsedAt: "2024-07-30T08:15:55Z" },
];

const LOG_TEMPLATES: Record<string, string[]> = {
  jellyfin: [
    "[INF] [12] Emby.Server.Implementations.HttpServer.WebSocketManager: WS \"192.168.1.24\" request",
    "[INF] [8] Jellyfin.Api.Helpers.MediaInfoHelper: User policy for alex. EnablePlaybackRemuxing: True",
    "[INF] [31] MediaBrowser.MediaEncoding.Transcoding.TranscodeManager: Transcoding to h264 for Living Room TV",
    "[WRN] [14] Emby.Server.Implementations.Library.LibraryManager: Library folder /media/movies/.trash is inaccessible or empty, skipping",
    "[INF] [5] Emby.Server.Implementations.ScheduledTasks.TaskManager: Scan Media Library Completed after 0 minute(s) and 41 seconds",
  ],
  sonarr: [
    "[Info] RssSyncService: Starting RSS Sync",
    "[Info] DownloadDecisionMaker: Processing 87 releases",
    "[Info] RssSyncService: RSS Sync Completed. Reports found: 87, Reports grabbed: 1",
    "[Info] DownloadService: Report sent to qBittorrent. Severance S02E04 1080p",
  ],
  radarr: [
    "[Info] RssSyncService: Starting RSS Sync",
    "[Info] RefreshMovieService: Updating info for Dune: Part Two",
    "[Warn] ImportListSyncService: Trakt list sync returned 0 items",
    "[Info] RssSyncService: RSS Sync Completed. Reports found: 52, Reports grabbed: 0",
  ],
  prowlarr: [
    "[Info] IndexerStatusService: Indexer status check completed",
    "[Info] ApplicationService: Syncing indexers to Sonarr",
    "[Info] ApplicationService: Syncing indexers to Radarr",
  ],
  "immich-server": [
    "[Nest] 7  - LOG [Api:EventRepository] Websocket Connect: 9fQx2c",
    "[Nest] 7  - LOG [Microservices:JobService] Thumbnail generation queued for 14 assets",
    "[Nest] 7  - WARN [Microservices:SmartInfoService] Machine learning server unreachable at http://immich-machine-learning:3003",
    "!Error: connect ECONNREFUSED 172.19.0.4:3003",
  ],
  "immich-machine-learning": [
    "[INFO] Starting gunicorn 22.0.0",
    "[INFO] Loading clip model 'ViT-B-32__openai' to memory",
    "!Worker (pid:9) was sent SIGKILL! Perhaps out of memory?",
  ],
  "immich-postgres": [
    "LOG:  checkpoint starting: time",
    "LOG:  checkpoint complete: wrote 412 buffers (2.5%)",
    "LOG:  automatic vacuum of table \"immich.public.assets\": index scans: 1",
  ],
  "immich-redis": ["1:M * 100 changes in 300 seconds. Saving...", "1:M * Background saving started by pid 412", "1:M * Background saving terminated with success"],
  homeassistant: [
    "INFO (MainThread) [homeassistant.components.automation.porch_light] Porch light at sunset: Running automation actions",
    "INFO (MainThread) [homeassistant.components.mqtt] Connected to MQTT server mosquitto:1883",
    "!WARNING (MainThread) [homeassistant.components.zha] Device 0x4f21 did not respond to ping",
    "INFO (SyncWorker_3) [homeassistant.components.recorder] Purging events older than 10 days",
  ],
  mosquitto: [
    "New connection from 172.20.0.3:51544 on port 1883.",
    "New client connected from 172.20.0.3:51544 as homeassistant (p2, c1, k60).",
    "Saving in-memory database to /mosquitto/data/mosquitto.db.",
  ],
  grafana: [
    "logger=context userId=1 orgId=1 uname=admin t=info msg=\"Request Completed\" method=GET path=/api/dashboards/uid/node status=200",
    "!logger=tsdb.prometheus t=error msg=\"Instant query failed\" error=\"Post http://prometheus:9090/api/v1/query: dial tcp: connection refused\"",
    "logger=cleanup t=info msg=\"Completed cleanup jobs\" duration=12.4ms",
  ],
  prometheus: [
    "ts=level=info msg=\"Starting Prometheus Server\" mode=server version=2.54.1",
    "!ts=level=error msg=\"Error loading config (--config.file=/etc/prometheus/prometheus.yml)\" err=\"parsing YAML file: yaml: line 23: did not find expected key\"",
  ],
  "node-exporter": ["level=info msg=\"Listening on\" address=[::]:9100", "level=info msg=\"TLS is disabled.\" http2=false"],
  nextcloud: ["AH00558: apache2: Could not reliably determine the server's fully qualified domain name", "!AH00169: caught SIGTERM, shutting down"],
  "nextcloud-db": ["[Note] InnoDB: Buffer pool(s) load completed", "[Note] mariadbd: ready for connections.", "[Note] mariadbd (initiated by: unknown): Normal shutdown"],
  "uptime-kuma": ["[MONITOR] INFO: Monitor #3 'Jellyfin': Successful Response: 41 ms", "[MONITOR] INFO: Monitor #5 'Immich': Successful Response: 88 ms", "![MONITOR] WARN: Monitor #7 'Nextcloud': Failing: connect ECONNREFUSED"],
  portainer: ["INF github.com/portainer/portainer/api/http/server.go:358 > starting HTTPS server | bind_address=:9443", "INF snapshot completed | endpoint=local"],
  "whoami-test": ["Starting up on port 80", "!flag provided but not defined: -verbose"],
};

const humanDuration = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 1) return "Less than a second";
  if (s === 1) return "1 second";
  if (s < 60) return `${s} seconds`;
  const m = Math.round(s / 60);
  if (m === 1) return "About a minute";
  if (m < 60) return `${m} minutes`;
  const h = Math.round(s / 3600);
  if (h === 1) return "About an hour";
  if (h < 48) return `${h} hours`;
  const d = Math.round(h / 24);
  if (d < 14) return `${d} days`;
  if (d < 90) return `${Math.round(d / 7)} weeks`;
  if (d < 730) return `${Math.round(d / 30)} months`;
  return `${Math.round(d / 365)} years`;
};

const RUNNING_LIKE: ContainerState[] = ["running", "restarting", "paused"];

export class MockDockerClient implements DockerClient {
  readonly mode = "demo" as const;
  private containers = new Map<string, MockContainer>();
  private images = new Map<string, MockImage>();
  private volumes = new Map<string, MockVolume>();
  private buildCache = new Map<string, BuildCacheEntry>();
  private readonly dataDir: string;

  constructor(opts: { dataDir?: string; now?: number } = {}) {
    this.dataDir = path.resolve(/*turbopackIgnore: true*/ opts.dataDir ?? process.env.HOME_DATA_DIR ?? "./data");
    const now = opts.now ?? Date.now();
    for (const [tag, size, sharedSize, ageDays] of IMAGE_SEEDS) {
      const id = sha(tag);
      const digest = `${digestNameFor(tag)}@${id}`;
      this.images.set(id, { id, repoTags: [tag], repoDigests: [digest], size, sharedSize, createdAt: BASE - ageDays * DAY });
    }
    for (const [seed, size, sharedSize, ageDays] of DANGLING_SEEDS) {
      const id = sha(seed);
      this.images.set(id, { id, repoTags: [], repoDigests: [], size, sharedSize, createdAt: BASE - ageDays * DAY });
    }
    for (const s of CONTAINER_SEEDS) {
      const id = `c-${s.name}`;
      this.containers.set(id, {
        id,
        name: s.name,
        image: s.image,
        project: s.project,
        service: s.project && s.name.startsWith(`${s.project}-`) ? s.name.slice(s.project.length + 1) : s.name,
        state: s.state ?? "running",
        exitCode: s.exitCode ?? 0,
        hasHealthcheck: s.health !== undefined,
        changedAt: now - s.agoMin * MIN,
        createdAt: BASE - s.createdDays * DAY,
        sizeRw: s.sizeRw,
        volumes: s.volumes ?? [],
        cpu: s.cpu ?? 0.5,
        mem: (s.memMb ?? 64) * 1024 * 1024,
      });
    }
    VOLUME_SEEDS.forEach(([name, size, labels], i) => {
      this.volumes.set(name, {
        name,
        driver: "local",
        size,
        labels: labels ?? {},
        createdAt: new Date(BASE - (60 - i * 3) * DAY).toISOString(),
      });
    });
    for (const b of BUILD_CACHE_SEEDS) this.buildCache.set(b.id, { ...b });
  }

  private get(id: string): MockContainer {
    const c = this.containers.get(id) ?? [...this.containers.values()].find((x) => x.name === id);
    if (!c) throw new Error(`No such container: ${id}`);
    return c;
  }

  private health(c: MockContainer, now: number): ContainerHealth | undefined {
    if (!c.hasHealthcheck || c.state !== "running") return undefined;
    if (c.forceHealth) return c.forceHealth;
    return now - c.changedAt < 20_000 ? "starting" : "healthy";
  }

  private status(c: MockContainer, now: number, health?: ContainerHealth): string {
    const ago = humanDuration(now - c.changedAt);
    switch (c.state) {
      case "running": {
        const h = health === "starting" ? " (health: starting)" : health ? ` (${health})` : "";
        return `Up ${ago}${h}`;
      }
      case "restarting":
        return `Restarting (${c.exitCode}) ${(Math.floor(now / 1000) % 50) + 2} seconds ago`;
      case "created":
        return "Created";
      case "paused":
        return `Up ${ago} (Paused)`;
      case "dead":
        return "Dead";
      default:
        return `Exited (${c.exitCode}) ${ago} ago`;
    }
  }

  private summarize(c: MockContainer, now: number, withSize: boolean): ContainerSummary {
    const health = this.health(c, now);
    const imageId = sha(c.image);
    const labels: Record<string, string> = {};
    if (c.project) {
      const configFiles = c.configFiles ?? this.composePath(c.project);
      labels["com.docker.compose.project"] = c.project;
      labels["com.docker.compose.service"] = c.service ?? c.name;
      labels["com.docker.compose.project.config_files"] = configFiles;
      labels["com.docker.compose.project.working_dir"] = path.dirname(configFiles.split(",")[0]);
    }
    if (c.extraLabels) Object.assign(labels, c.extraLabels);
    return {
      id: c.id,
      name: c.name,
      image: c.image,
      imageId,
      state: c.state,
      status: this.status(c, now, health),
      ...(health ? { health } : {}),
      labels,
      createdAt: c.createdAt,
      ...(withSize ? { sizeRw: c.sizeRw } : {}),
      ...(c.project
        ? {
            composeProject: c.project,
            composeService: labels["com.docker.compose.service"],
            composeConfigFiles: labels["com.docker.compose.project.config_files"],
          }
        : {}),
      ...(c.ports && c.ports.length > 0 ? { ports: c.ports.map((p) => ({ ...p })) } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Compose support for the mock compose runner (demo mode)
  // -------------------------------------------------------------------------

  hasImage(tag: string): boolean {
    return [...this.images.values()].some((i) => i.repoTags.includes(tag));
  }

  /** Simulate a pull: adds the image if missing. Returns true when it was new. */
  ensureImage(tag: string): boolean {
    if (this.hasImage(tag)) return false;
    const id = sha(tag);
    const seed = [...tag].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
    this.images.set(id, {
      id,
      repoTags: [tag],
      repoDigests: [`${digestNameFor(tag)}@${id}`],
      size: 40 * MB + (seed % 900) * MB,
      sharedSize: 0,
      createdAt: Date.now() - (seed % 60) * DAY,
    });
    return true;
  }

  /** Create the volume if missing. Returns true when it was new. */
  ensureVolume(name: string, labels: Record<string, string> = {}): boolean {
    if (this.volumes.has(name)) return false;
    this.volumes.set(name, { name, driver: "local", size: 0, labels, createdAt: new Date().toISOString() });
    return true;
  }

  composeProjectContainers(project: string): ContainerSummary[] {
    const now = Date.now();
    return [...this.containers.values()].filter((c) => c.project === project).map((c) => this.summarize(c, now, false));
  }

  /**
   * `docker compose up -d --remove-orphans` against the in-memory state:
   * replaces the project's containers with fresh running ones, removes orphans,
   * and fails like Docker on container-name or host-port conflicts.
   */
  upsertComposeProject(project: string, services: MockComposeService[], configFiles: string): MockComposeResult {
    const existing = [...this.containers.values()].filter((c) => c.project === project);
    const nameFor = (s: MockComposeService) => s.containerName || `${project}-${s.name}-1`;

    for (const s of services) {
      const name = nameFor(s);
      const clash = [...this.containers.values()].find((c) => c.name === name && c.project !== project);
      if (clash) {
        throw new Error(
          `Error response from daemon: Conflict. The container name "/${name}" is already in use by container "${clash.id}". You have to remove (or rename) that container to be able to reuse that name.`,
        );
      }
      for (const p of s.ports ?? []) {
        if (!p.published) continue;
        const busy = [...this.containers.values()].find(
          (c) =>
            c.project !== project &&
            RUNNING_LIKE.includes(c.state) &&
            (c.ports ?? []).some((x) => x.publicPort === p.published && x.type === p.protocol),
        );
        if (busy) {
          throw new Error(
            `Error response from daemon: driver failed programming external connectivity on endpoint ${name}: Bind for 0.0.0.0:${p.published} failed: port is already allocated`,
          );
        }
      }
    }

    const result: MockComposeResult = { created: [], recreated: [], removed: [] };
    const wanted = new Set(services.map((s) => s.name));
    for (const c of existing) {
      if (!wanted.has(c.service ?? c.name)) {
        this.containers.delete(c.id);
        result.removed.push(c.name);
      }
    }
    const now = Date.now();
    for (const s of services) {
      this.ensureImage(s.image);
      for (const v of s.volumes ?? []) this.ensureVolume(v, { "com.docker.compose.project": project });
      const prev = existing.find((c) => (c.service ?? c.name) === s.name);
      if (prev) this.containers.delete(prev.id);
      const name = nameFor(s);
      const id = `c-${createHash("sha256").update(`${project}/${s.name}/${now}/${Math.random()}`).digest("hex").slice(0, 12)}`;
      const seed = [...name].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 11);
      this.containers.set(id, {
        id,
        name,
        image: s.image,
        project,
        service: s.name,
        state: "running",
        exitCode: 0,
        hasHealthcheck: s.healthcheck === true,
        changedAt: now,
        createdAt: now,
        sizeRw: (seed % 40) * MB,
        volumes: [...(s.volumes ?? [])],
        cpu: Math.round(((seed % 30) / 10 + 0.1) * 10) / 10,
        mem: (32 + (seed % 400)) * 1024 * 1024,
        configFiles,
        ports: (s.ports ?? []).map((p) => ({
          privatePort: p.target,
          ...(p.published ? { publicPort: p.published, ip: "0.0.0.0" } : {}),
          type: p.protocol,
        })),
        ...(s.cmd && s.cmd.length > 0 ? { cmd: [...s.cmd] } : {}),
        ...(s.env ? { env: { ...s.env } } : {}),
      });
      (prev ? result.recreated : result.created).push(name);
    }
    return result;
  }

  /** `docker compose down [--volumes]`. Returns removed container + volume names. */
  removeComposeProject(project: string, opts: { volumes?: boolean } = {}): { containers: string[]; volumes: string[] } {
    const containers: string[] = [];
    for (const c of [...this.containers.values()]) {
      if (c.project === project) {
        this.containers.delete(c.id);
        containers.push(c.name);
      }
    }
    const volumes: string[] = [];
    if (opts.volumes) {
      for (const v of [...this.volumes.values()]) {
        if (v.labels["com.docker.compose.project"] === project && this.refCount(v.name) === 0) {
          this.volumes.delete(v.name);
          volumes.push(v.name);
        }
      }
    }
    return { containers, volumes };
  }

  /** `docker compose restart`: restarts every container of the project. */
  restartComposeProject(project: string): string[] {
    const names: string[] = [];
    const now = Date.now();
    for (const c of this.containers.values()) {
      if (c.project !== project) continue;
      c.state = "running";
      c.exitCode = 0;
      c.changedAt = now;
      names.push(c.name);
    }
    return names;
  }

  composePath(project: string): string {
    return path.join(this.dataDir, "demo", project, "compose.yaml");
  }

  setHealth(id: string, health: ContainerHealth | undefined): void {
    const c = this.get(id);
    c.hasHealthcheck = c.hasHealthcheck || health !== undefined;
    c.forceHealth = health;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async listContainers(): Promise<ContainerSummary[]> {
    const now = Date.now();
    return [...this.containers.values()].map((c) => this.summarize(c, now, false));
  }

  async inspectContainer(id: string): Promise<ContainerInspectInfo> {
    const c = this.get(id);
    return {
      id: c.id,
      name: c.name,
      mounts: await this.mountsFor(c),
      ...(c.env ? { env: { ...c.env } } : {}),
      ...(c.cmd ? { cmd: [...c.cmd] } : {}),
    };
  }

  private volumeMountpoint(name: string): string {
    return `/var/lib/docker/volumes/${name}/_data`;
  }

  /**
   * Mounts come from the container's compose file when it can be read (exactly
   * what `docker compose up` would have created), plus any volume the mock
   * container references that the file doesn't mention; otherwise from seeds.
   */
  private async mountsFor(c: MockContainer): Promise<ContainerMount[]> {
    const out = (c.project ? await this.composeMounts(c) : null) ?? [];
    if (out.length === 0) {
      for (const b of SEED_BINDS[c.name] ?? []) {
        out.push({ type: "bind", source: b.source, destination: b.target, readOnly: b.readOnly === true });
      }
    }
    for (const v of c.volumes) {
      if (out.some((m) => m.type === "volume" && m.name === v)) continue;
      const target = SEED_VOLUME_TARGETS[v] ?? (/config$/.test(v) ? "/config" : "/data");
      out.push({ type: "volume", name: v, source: this.volumeMountpoint(v), destination: target, readOnly: false, driver: "local" });
    }
    return out;
  }

  private async composeMounts(c: MockContainer): Promise<ContainerMount[] | null> {
    const project = c.project!;
    const file = (c.configFiles ?? this.composePath(project)).split(",")[0];
    const text = await fs.readFile(file, "utf8").catch(() => null);
    if (text === null) return null;
    const parsed = parseCompose(text);
    if (!parsed.ok) return null;
    const svc = parsed.model.services.find(
      (s) => s.name === c.service || s.containerName === c.name || `${project}-${s.name}-1` === c.name,
    );
    if (!svc) return null;
    const dir = path.dirname(file);
    return svc.volumes.map((v): ContainerMount => {
      if (v.type === "tmpfs") return { type: "tmpfs", source: "", destination: v.target, readOnly: v.readOnly };
      if (v.type === "bind") {
        const src = v.source ?? "";
        const abs = src.startsWith(".") ? path.posix.join(dir.replace(/\\/g, "/"), src) : src;
        return { type: "bind", source: abs, destination: v.target, readOnly: v.readOnly };
      }
      // Seeded volumes predate the demo compose files and aren't always project-prefixed.
      const candidates = v.source ? [`${project}_${v.source}`, v.source] : [];
      const name =
        candidates.find((n) => c.volumes.includes(n)) ??
        candidates.find((n) => this.volumes.has(n)) ??
        candidates[0] ??
        createHash("sha256").update(`${c.id}:${v.target}`).digest("hex");
      return { type: "volume", name, source: this.volumeMountpoint(name), destination: v.target, readOnly: v.readOnly, driver: "local" };
    });
  }

  async getStats(id: string): Promise<ContainerStats | null> {
    const c = this.get(id);
    if (c.state !== "running") return null;
    const phase = [...c.id].reduce((a, ch) => a + ch.charCodeAt(0), 0);
    const wave = Math.sin(Date.now() / 5000 + phase);
    return {
      cpuPercent: Math.round(c.cpu * (1 + 0.3 * wave) * 100) / 100,
      memBytes: Math.round(c.mem * (1 + 0.04 * wave)),
      memLimitBytes: 16 * GiB,
    };
  }

  async start(id: string): Promise<void> {
    const c = this.get(id);
    if (c.state === "running") return;
    c.state = "running";
    c.exitCode = 0;
    c.changedAt = Date.now();
  }

  async stop(id: string): Promise<void> {
    const c = this.get(id);
    if (!RUNNING_LIKE.includes(c.state)) return;
    c.state = "exited";
    c.exitCode = 0;
    c.changedAt = Date.now();
  }

  async restart(id: string): Promise<void> {
    const c = this.get(id);
    c.state = "running";
    c.exitCode = 0;
    c.changedAt = Date.now();
  }

  async logs(id: string, opts: { tail: number; since?: number }): Promise<LogLine[]> {
    const c = this.get(id);
    if (c.state === "created") return [];
    const templates = LOG_TEMPLATES[c.name] ?? ["Service heartbeat ok", "Handled request in 12ms"];
    const end = c.state === "exited" || c.state === "dead" ? c.changedAt : Date.now();
    const tail = Math.max(0, Math.min(Math.floor(opts.tail), 5000));
    const step = 7_000;
    const lines: LogLine[] = [];
    for (let i = tail - 1; i >= 0; i--) {
      const ts = end - i * step;
      if (opts.since !== undefined && ts < opts.since * 1000) continue;
      const seq = Math.floor(ts / step);
      const raw = templates[((seq % templates.length) + templates.length) % templates.length];
      const stderr = raw.startsWith("!");
      lines.push({ ts: new Date(ts).toISOString(), stream: stderr ? "stderr" : "stdout", text: stderr ? raw.slice(1) : raw });
    }
    return lines;
  }

  private refCount(volume: string): number {
    let n = 0;
    for (const c of this.containers.values()) if (c.volumes.includes(volume)) n++;
    return n;
  }

  async diskUsage(): Promise<DiskUsage> {
    const now = Date.now();
    const containers = [...this.containers.values()].map((c) => this.summarize(c, now, true));
    const images: ImageInfo[] = [...this.images.values()].map((img) => ({
      ...img,
      repoTags: [...img.repoTags],
      repoDigests: [...img.repoDigests],
      containers: containers.filter((c) => c.imageId === img.id).length,
    }));
    const volumes: VolumeInfo[] = [...this.volumes.values()].map((v) => ({
      name: v.name,
      driver: v.driver,
      mountpoint: `/var/lib/docker/volumes/${v.name}/_data`,
      size: v.size,
      refCount: this.refCount(v.name),
      labels: { ...v.labels },
      createdAt: v.createdAt,
    }));
    return { images, containers, volumes, buildCache: [...this.buildCache.values()].map((b) => ({ ...b })) };
  }

  async removeContainer(id: string): Promise<void> {
    const c = this.get(id);
    if (RUNNING_LIKE.includes(c.state)) {
      throw new Error(
        `conflict: You cannot remove a ${c.state} container ${c.id}. Stop the container before attempting removal or force remove`,
      );
    }
    this.containers.delete(c.id);
  }

  async removeImage(id: string): Promise<void> {
    const img = this.images.get(id) ?? [...this.images.values()].find((i) => i.repoTags.includes(id));
    if (!img) throw new Error(`No such image: ${id}`);
    const user = [...this.containers.values()].find((c) => sha(c.image) === img.id);
    if (user) {
      throw new Error(
        `conflict: unable to delete ${img.id.slice(7, 19)} (must be forced) - image is being used by container ${user.id}`,
      );
    }
    this.images.delete(img.id);
  }

  async removeVolume(name: string): Promise<void> {
    if (!this.volumes.has(name)) throw new Error(`No such volume: ${name}`);
    const users = [...this.containers.values()].filter((c) => c.volumes.includes(name)).map((c) => c.id);
    if (users.length > 0) throw new Error(`remove ${name}: volume is in use - [${users.join(", ")}]`);
    this.volumes.delete(name);
  }

  async pruneBuildCache(ids: string[]): Promise<BuildCachePruneResult> {
    let reclaimedBytes = 0;
    const results: BuildCachePruneResult["results"] = [];
    for (const id of new Set(ids)) {
      const entry = this.buildCache.get(id);
      if (!entry) {
        results.push({ id, ok: false, error: `No such build cache entry: ${id}` });
        continue;
      }
      if (entry.inUse) {
        results.push({ id, ok: false, error: "Build cache entry is in use" });
        continue;
      }
      reclaimedBytes += entry.size;
      this.buildCache.delete(id);
      results.push({ id, ok: true });
    }
    return { reclaimedBytes, results };
  }

  // -------------------------------------------------------------------------
  // Domains (system containers + networks)
  // -------------------------------------------------------------------------

  private networkAttachments = new Map<string, Set<string>>();

  /** Networks a compose container joins by default (`<project>_default`). */
  private defaultNetworks(c: MockContainer): Set<string> {
    const n = this.networkAttachments.get(c.id);
    if (n && n.size > 0) return n;
    return new Set(c.project ? [`${c.project}_default`] : ["bridge"]);
  }

  async ensureSystemContainer(spec: SystemContainerSpec): Promise<SystemContainerResult> {
    const hash = createHash("sha256").update(JSON.stringify({ image: spec.image, cmd: spec.cmd, env: spec.env ?? {}, labels: spec.labels })).digest("hex").slice(0, 16);
    const labels = { ...spec.labels, "home.spec-hash": hash, "home.system": "true" };
    const existing = [...this.containers.values()].find((c) => c.name === spec.name);
    const create = () => {
      this.ensureImage(spec.image);
      const id = `c-sys-${createHash("sha256").update(`${spec.name}/${Date.now()}`).digest("hex").slice(0, 10)}`;
      this.containers.set(id, {
        id,
        name: spec.name,
        image: spec.image,
        state: "running",
        exitCode: 0,
        hasHealthcheck: false,
        changedAt: Date.now(),
        createdAt: Date.now(),
        sizeRw: 2 * MB,
        volumes: [],
        cpu: 0.1,
        mem: 16 * 1024 * 1024,
        extraLabels: labels,
        ...(spec.env ? { env: { ...spec.env } } : {}),
        ...(spec.cmd && spec.cmd.length > 0 ? { cmd: [...spec.cmd] } : {}),
      });
      this.networkAttachments.set(id, new Set(["bridge"]));
      return id;
    };
    if (existing) {
      const cur = existing.extraLabels?.["home.spec-hash"];
      if (cur === hash) {
        const started = existing.state !== "running";
        if (started) {
          existing.state = "running";
          existing.changedAt = Date.now();
        }
        return { id: existing.id, created: false, started };
      }
      this.containers.delete(existing.id);
      const id = create();
      return { id, created: true, started: true };
    }
    const id = create();
    return { id, created: true, started: true };
  }

  async listNetworks(): Promise<NetworkSummary[]> {
    const out: NetworkSummary[] = [
      { id: "net-bridge", name: "bridge", driver: "bridge", labels: {} },
      { id: "net-host", name: "host", driver: "host", labels: {} },
      { id: "net-none", name: "none", driver: "null", labels: {} },
    ];
    const seen = new Set(out.map((n) => n.name));
    const projects = new Set([...this.containers.values()].map((c) => c.project).filter((p): p is string => !!p));
    for (const p of [...projects].sort()) {
      const name = `${p}_default`;
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ id: `net-${name}`, name, driver: "bridge", labels: { "com.docker.compose.project": p } });
    }
    return out;
  }

  async connectNetwork(network: string, container: string): Promise<void> {
    const nets = await this.listNetworks();
    const net = nets.find((n) => n.name === network || n.id === network);
    if (!net) throw new Error(`Error response from daemon: network ${network} not found`);
    const c = this.get(container);
    const set = this.networkAttachments.get(c.id) ?? this.defaultNetworks(c);
    set.add(net.name);
    this.networkAttachments.set(c.id, set);
  }

  async disconnectNetwork(network: string, container: string): Promise<void> {
    const nets = await this.listNetworks();
    const net = nets.find((n) => n.name === network || n.id === network);
    if (!net) return; // network gone: goal state reached
    const c = this.containers.get(container) ?? [...this.containers.values()].find((x) => x.name === container);
    if (!c) return;
    this.networkAttachments.get(c.id)?.delete(net.name);
  }

  async containerNetworks(id: string): Promise<string[]> {
    const c = this.get(id);
    return [...this.defaultNetworks(c)].sort();
  }

  // -------------------------------------------------------------------------
  // Backups (ephemeral helpers + exec)
  // -------------------------------------------------------------------------

  async runEphemeral(spec: EphemeralRunSpec): Promise<EphemeralRunResult> {
    const had = this.hasImage(spec.image);
    this.ensureImage(spec.image);
    const lines = [
      ...(had ? [] : [`Unable to find image '${spec.image}' locally`, `Status: Downloaded newer image for ${spec.image}`]),
      `running: ${spec.cmd.join(" ")}`,
    ];
    if (spec.cmd.join(" ").includes("HOME_EPH_FAIL")) {
      lines.push("helper failed");
      return { exitCode: 1, output: lines.join("\n") };
    }
    return { exitCode: 0, output: lines.join("\n") };
  }

  async execInContainer(id: string, cmd: string[], _opts: { timeoutMs?: number } = {}): Promise<ExecResult> {
    const c = this.get(id);
    if (c.state !== "running") {
      throw new Error(`Error response from daemon: container ${c.id} is not running`);
    }
    if (cmd.join(" ").includes("HOME_EXEC_FAIL")) return { exitCode: 1, output: "command failed\n" };
    return { exitCode: 0, output: `ran \`${cmd.join(" ")}\` in ${c.name}\n` };
  }

  async sendInput(id: string, _data: string): Promise<void> {
    const c = this.get(id);
    if (c.state !== "running") {
      throw new Error(`Error response from daemon: container ${c.id} is not running`);
    }
  }
}

declare global {
  var __homeMockDocker: MockDockerClient | undefined;
}

export function createMockDocker(opts?: { dataDir?: string; now?: number }): MockDockerClient {
  return new MockDockerClient(opts);
}

export function getMockDocker(): MockDockerClient {
  globalThis.__homeMockDocker ??= new MockDockerClient();
  return globalThis.__homeMockDocker;
}
