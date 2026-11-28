import Docker from "dockerode";
import type {
  ContainerHealth,
  ContainerInspectInfo,
  ContainerMount,
  ContainerPort,
  ContainerState,
  ContainerStats,
  ContainerSummary,
  DiskUsage,
  DockerClient,
  LogLine,
} from "./types";

const TS_RE = /^(\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:\d{2}))\s?(.*)$/;

function toLine(raw: string, stream: LogLine["stream"]): LogLine {
  const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  const m = TS_RE.exec(text);
  return m ? { ts: m[1], stream, text: m[2] } : { ts: "", stream, text };
}

function looksMultiplexed(buf: Buffer): boolean {
  return buf.length >= 8 && buf[0] <= 2 && buf[1] === 0 && buf[2] === 0 && buf[3] === 0;
}

export function demuxDockerLogs(buf: Buffer, tty: boolean): LogLine[] {
  const out: LogLine[] = [];
  if (tty || !looksMultiplexed(buf)) {
    const lines = buf.toString("utf8").split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    return lines.map((l) => toLine(l, "stdout"));
  }
  const pending: Record<LogLine["stream"], string> = { stdout: "", stderr: "" };
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const stream: LogLine["stream"] = buf[offset] === 2 ? "stderr" : "stdout";
    const size = buf.readUInt32BE(offset + 4);
    const chunk = buf.subarray(offset + 8, Math.min(buf.length, offset + 8 + size)).toString("utf8");
    offset += 8 + size;
    const parts = (pending[stream] + chunk).split("\n");
    pending[stream] = parts.pop() ?? "";
    for (const p of parts) out.push(toLine(p, stream));
  }
  for (const stream of ["stdout", "stderr"] as const) if (pending[stream]) out.push(toLine(pending[stream], stream));
  return out;
}

export function parseHealth(status: string): ContainerHealth | undefined {
  if (status.includes("(healthy)")) return "healthy";
  if (status.includes("(unhealthy)")) return "unhealthy";
  if (status.includes("(health: starting)")) return "starting";
  return undefined;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toSummary(c: any): ContainerSummary {
  const labels: Record<string, string> = c.Labels ?? {};
  const status: string = c.Status ?? "";
  const health = parseHealth(status);
  const project = labels["com.docker.compose.project"];
  const ports = toPorts(c.Ports);
  return {
    id: c.Id,
    name: String(c.Names?.[0] ?? c.Id).replace(/^\//, ""),
    image: c.Image,
    imageId: c.ImageID,
    state: (c.State ?? "exited") as ContainerState,
    status,
    ...(health ? { health } : {}),
    labels,
    createdAt: (c.Created ?? 0) * 1000,
    ...(typeof c.SizeRw === "number" ? { sizeRw: c.SizeRw } : {}),
    ...(project
      ? {
          composeProject: project,
          composeService: labels["com.docker.compose.service"],
          composeConfigFiles: labels["com.docker.compose.project.config_files"],
        }
      : {}),
    ...(ports.length > 0 ? { ports } : {}),
  };
}

function toPorts(raw: any): ContainerPort[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ContainerPort[] = [];
  for (const p of raw) {
    if (typeof p?.PrivatePort !== "number") continue;
    const type = p.Type === "udp" ? "udp" : "tcp";
    const key = `${p.PrivatePort}/${p.PublicPort ?? ""}/${type}`;
    if (seen.has(key)) continue; // IPv4 + IPv6 bindings are reported twice
    seen.add(key);
    out.push({
      privatePort: p.PrivatePort,
      ...(typeof p.PublicPort === "number" ? { publicPort: p.PublicPort } : {}),
      type,
      ...(typeof p.IP === "string" && p.IP ? { ip: p.IP } : {}),
    });
  }
  return out;
}

/** Map `docker inspect` JSON to ContainerInspectInfo (Mounts + HostConfig.Tmpfs). */
export function toInspectInfo(info: any): ContainerInspectInfo {
  const mounts: ContainerMount[] = [];
  for (const m of Array.isArray(info?.Mounts) ? info.Mounts : []) {
    if (typeof m?.Destination !== "string") continue;
    const type: ContainerMount["type"] =
      m.Type === "volume" || m.Type === "bind" || m.Type === "tmpfs" ? m.Type : "other";
    mounts.push({
      type,
      ...(type === "volume" && typeof m.Name === "string" && m.Name ? { name: m.Name } : {}),
      source: typeof m.Source === "string" ? m.Source : "",
      destination: m.Destination,
      readOnly: m.RW === false,
      ...(typeof m.Driver === "string" && m.Driver ? { driver: m.Driver } : {}),
    });
  }
  // `tmpfs:` in compose / `--tmpfs` lands in HostConfig.Tmpfs, not Mounts.
  const tmpfs = info?.HostConfig?.Tmpfs;
  if (tmpfs && typeof tmpfs === "object") {
    for (const [destination, opts] of Object.entries(tmpfs as Record<string, string>)) {
      if (mounts.some((m) => m.destination === destination)) continue;
      mounts.push({
        type: "tmpfs",
        source: "",
        destination,
        readOnly: String(opts ?? "").split(",").includes("ro"),
      });
    }
  }
  return {
    id: String(info?.Id ?? ""),
    name: String(info?.Name ?? info?.Id ?? "").replace(/^\//, ""),
    mounts,
  };
}

export function computeStats(s: any): ContainerStats | null {
  const mem = s?.memory_stats;
  if (!mem || typeof mem.usage !== "number") return null;
  const cpu = s.cpu_stats ?? {};
  const pre = s.precpu_stats ?? {};
  const cpuDelta = (cpu.cpu_usage?.total_usage ?? 0) - (pre.cpu_usage?.total_usage ?? 0);
  const sysDelta = (cpu.system_cpu_usage ?? 0) - (pre.system_cpu_usage ?? 0);
  const cpus = cpu.online_cpus ?? cpu.cpu_usage?.percpu_usage?.length ?? 1;
  const hasPre = pre.cpu_usage?.total_usage !== undefined && pre.system_cpu_usage !== undefined;
  const cpuPercent = hasPre && cpuDelta > 0 && sysDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;
  const cache = mem.stats?.inactive_file ?? mem.stats?.total_inactive_file ?? mem.stats?.cache ?? 0;
  return {
    cpuPercent: Math.round(cpuPercent * 100) / 100,
    memBytes: Math.max(0, mem.usage - cache),
    memLimitBytes: mem.limit ?? 0,
  };
}

export function defaultSocketPath(): string {
  return process.env.DOCKER_SOCKET ?? (process.platform === "win32" ? "//./pipe/docker_engine" : "/var/run/docker.sock");
}

export class RealDockerClient implements DockerClient {
  readonly mode = "docker" as const;
  private readonly docker: Docker;

  constructor(socketPath = defaultSocketPath()) {
    this.docker = new Docker({ socketPath });
  }

  async ping(): Promise<boolean> {
    try {
      await this.docker.ping();
      return true;
    } catch {
      return false;
    }
  }

  async listContainers(): Promise<ContainerSummary[]> {
    const list = await this.docker.listContainers({ all: true, size: false });
    return list.map(toSummary);
  }

  async inspectContainer(id: string): Promise<ContainerInspectInfo> {
    const info: any = await this.docker.getContainer(id).inspect();
    return toInspectInfo(info);
  }

  async getStats(id: string): Promise<ContainerStats | null> {
    const stats = await this.docker.getContainer(id).stats({ stream: false });
    return computeStats(stats);
  }

  async start(id: string): Promise<void> {
    await this.docker.getContainer(id).start();
  }

  async stop(id: string): Promise<void> {
    await this.docker.getContainer(id).stop();
  }

  async restart(id: string): Promise<void> {
    await this.docker.getContainer(id).restart();
  }

  async logs(id: string, opts: { tail: number; since?: number }): Promise<LogLine[]> {
    const container = this.docker.getContainer(id);
    const [info, buf] = await Promise.all([
      container.inspect(),
      container.logs({
        follow: false,
        stdout: true,
        stderr: true,
        timestamps: true,
        tail: opts.tail,
        ...(opts.since !== undefined ? { since: opts.since } : {}),
      }),
    ]);
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
    return demuxDockerLogs(data, Boolean(info.Config?.Tty));
  }

  async diskUsage(): Promise<DiskUsage> {
    const df: any = await this.docker.df();
    return {
      images: (df.Images ?? []).map((i: any) => ({
        id: i.Id,
        repoTags: (i.RepoTags ?? []).filter((t: string) => t !== "<none>:<none>"),
        size: i.Size ?? 0,
        sharedSize: i.SharedSize ?? -1,
        containers: i.Containers ?? -1,
        createdAt: (i.Created ?? 0) * 1000,
      })),
      containers: (df.Containers ?? []).map(toSummary),
      volumes: (df.Volumes ?? []).map((v: any) => ({
        name: v.Name,
        driver: v.Driver ?? "local",
        mountpoint: v.Mountpoint ?? "",
        size: v.UsageData?.Size ?? -1,
        refCount: v.UsageData?.RefCount ?? -1,
        labels: v.Labels ?? {},
        ...(v.CreatedAt ? { createdAt: v.CreatedAt } : {}),
      })),
      buildCache: (df.BuildCache ?? []).map((b: any) => ({
        id: b.ID,
        type: b.Type ?? "",
        description: b.Description ?? "",
        size: b.Size ?? 0,
        inUse: Boolean(b.InUse),
        shared: Boolean(b.Shared),
        ...(b.LastUsedAt ? { lastUsedAt: b.LastUsedAt } : {}),
      })),
    };
  }

  async removeContainer(id: string): Promise<void> {
    await this.docker.getContainer(id).remove({ v: false });
  }

  async removeImage(id: string): Promise<void> {
    // Only called from debloat cleanup, which re-scans and proves the image
    // is unreferenced — force is needed for multi-tagged images.
    await this.docker.getImage(id).remove({ force: true });
  }

  async removeVolume(name: string): Promise<void> {
    await this.docker.getVolume(name).remove();
  }

  async pruneBuildCache(ids: string[]): Promise<{ reclaimedBytes: number }> {
    if (ids.length === 0) return { reclaimedBytes: 0 };
    const modem = (this.docker as any).modem;
    const res: any = await new Promise((resolve, reject) => {
      modem.dial(
        {
          path: "/build/prune?",
          method: "POST",
          options: { filters: JSON.stringify({ id: ids }) },
          statusCodes: { 200: true, 400: "bad parameter", 500: "server error" },
        },
        (err: unknown, data: unknown) => (err ? reject(err) : resolve(data)),
      );
    });
    return { reclaimedBytes: Number(res?.SpaceReclaimed ?? 0) };
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */
