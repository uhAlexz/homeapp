import { createHash } from "node:crypto";
import Docker from "dockerode";
import type {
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
  LogLine,
  NetworkSummary,
  SystemContainerResult,
  SystemContainerSpec,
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
    ...(labels["com.docker.swarm.service.name"]
      ? { swarmService: labels["com.docker.swarm.service.name"] }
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
  // `Config.Env` is a "KEY=value" list — reduce to a map for feature checks
  // (e.g. Minecraft adoption detection reads EULA/TYPE).
  const env: Record<string, string> = {};
  for (const e of Array.isArray(info?.Config?.Env) ? info.Config.Env : []) {
    if (typeof e !== "string") continue;
    const i = e.indexOf("=");
    if (i > 0) env[e.slice(0, i)] = e.slice(i + 1);
  }
  const toCmdArray = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
    return typeof v === "string" ? [v] : [];
  };
  const cmd = [...toCmdArray(info?.Config?.Entrypoint), ...toCmdArray(info?.Config?.Cmd)];
  return {
    id: String(info?.Id ?? ""),
    name: String(info?.Name ?? info?.Id ?? "").replace(/^\//, ""),
    mounts,
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(cmd.length > 0 ? { cmd } : {}),
    tty: info?.Config?.Tty === true,
    openStdin: info?.Config?.OpenStdin === true,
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

/** docker-modem errors carry `statusCode`; 4xx means the daemon rejected the request itself. */
function isHttp4xx(err: unknown): boolean {
  const code = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === "number" && code >= 400 && code < 500;
}

/** Prefer the daemon's JSON `{"message": …}` body over docker-modem's wrapped message. */
function dockerErrorMessage(err: unknown): string {
  const json = (err as { json?: { message?: unknown } } | null)?.json;
  if (typeof json?.message === "string" && json.message) return json.message;
  return (err instanceof Error ? err.message : String(err)).trim() || "Docker request failed";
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
        repoDigests: (i.RepoDigests ?? []).filter((d: string) => d && d !== "<none>@<none>"),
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

  /**
   * POST /build/prune with a JSON `filters` query arg; resolves to the number
   * of bytes the daemon reports reclaimed. Rejects with a docker-modem error
   * (err.statusCode carries the HTTP status) on non-200 responses.
   */
  private dialBuildPrune(filters: Record<string, string[]>): Promise<number> {
    const modem = (this.docker as any).modem;
    return new Promise<number>((resolve, reject) => {
      modem.dial(
        {
          path: "/build/prune?",
          method: "POST",
          options: { filters: JSON.stringify(filters) },
          statusCodes: { 200: true, 400: "bad parameter", 500: "server error" },
        },
        (err: unknown, data: any) => (err ? reject(err) : resolve(Number(data?.SpaceReclaimed ?? 0))),
      );
    });
  }

  /**
   * Prune specific build cache records. One `id`-filtered request is tried
   * first; the BuildKit-backed daemon (the only builder on Docker ≥ 23.x)
   * accepts each prune filter key at most once — `toBuildkitPruneInfo` in
   * moby's builder-next turns a multi-value `id` into 400 "filters expect
   * only one value". On a 4xx we fall back to one filtered request per id.
   * We never send an UNFILTERED prune: daemons that reject `id` entirely
   * fail each entry instead of wiping all build cache.
   */
  async pruneBuildCache(ids: string[]): Promise<BuildCachePruneResult> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return { reclaimedBytes: 0, results: [] };
    try {
      const reclaimedBytes = await this.dialBuildPrune({ id: unique });
      return { reclaimedBytes, results: unique.map((id) => ({ id, ok: true })) };
    } catch (err) {
      if (!isHttp4xx(err)) throw err; // transport / 5xx: whole-operation failure
    }
    let reclaimedBytes = 0;
    const results: BuildCachePruneResult["results"] = [];
    for (const id of unique) {
      try {
        reclaimedBytes += await this.dialBuildPrune({ id: [id] });
        results.push({ id, ok: true });
      } catch (err) {
        results.push({
          id,
          ok: false,
          error: isHttp4xx(err)
            ? `The Docker daemon rejected pruning this build cache entry: ${dockerErrorMessage(err)}`
            : dockerErrorMessage(err),
        });
      }
    }
    return { reclaimedBytes, results };
  }

  // -------------------------------------------------------------------------
  // Domains (system containers + networks)
  // -------------------------------------------------------------------------

  private async pullImage(image: string): Promise<void> {
    const stream = await this.docker.pull(image);
    await new Promise<void>((resolve, reject) => {
      this.docker.modem.followProgress(stream, (err: unknown) => (err ? reject(err) : resolve()), () => undefined);
    });
  }

  private async hasImage(image: string): Promise<boolean> {
    try {
      await this.docker.getImage(image).inspect();
      return true;
    } catch {
      return false;
    }
  }

  private async ensureImage(image: string): Promise<void> {
    if (!(await this.hasImage(image))) await this.pullImage(image);
  }

  async ensureSystemContainer(spec: SystemContainerSpec): Promise<SystemContainerResult> {
    const hash = createHash("sha256")
      .update(JSON.stringify({ image: spec.image, cmd: spec.cmd, env: spec.env ?? {}, labels: spec.labels }))
      .digest("hex")
      .slice(0, 16);
    const labels = { ...spec.labels, "home.spec-hash": hash, "home.system": "true" };
    const list = await this.docker.listContainers({ all: true });
    const found = list.find((c: any) => (c.Names ?? []).some((n: string) => n === `/${spec.name}` || n === spec.name));
    const spawn = async () => {
      await this.ensureImage(spec.image);
      const container = await this.docker.createContainer({
        name: spec.name,
        Image: spec.image,
        Cmd: spec.cmd,
        Env: Object.entries(spec.env ?? {}).map(([k, v]) => `${k}=${v}`),
        Labels: labels,
        HostConfig: { RestartPolicy: { Name: spec.restartPolicy ?? "unless-stopped" } },
      });
      await container.start();
      return container.id as string;
    };
    if (!found) {
      const id = await spawn();
      return { id, created: true, started: true };
    }
    const info: any = await this.docker.getContainer(found.Id).inspect();
    const cur = info?.Config?.Labels?.["home.spec-hash"];
    if (cur === hash) {
      const running = info?.State?.Running === true;
      if (!running) await this.docker.getContainer(found.Id).start();
      return { id: found.Id as string, created: false, started: !running };
    }
    const c = this.docker.getContainer(found.Id);
    if (info?.State?.Running === true) await c.stop().catch(() => undefined);
    await c.remove({ force: true });
    const id = await spawn();
    return { id, created: true, started: true };
  }

  async listNetworks(): Promise<NetworkSummary[]> {
    const list = await this.docker.listNetworks();
    return (list as any[]).map((n) => ({
      id: String(n.Id ?? ""),
      name: String(n.Name ?? ""),
      driver: String(n.Driver ?? ""),
      labels: (n.Labels ?? {}) as Record<string, string>,
    }));
  }

  async connectNetwork(network: string, container: string): Promise<void> {
    try {
      await this.docker.getNetwork(network).connect({ Container: container });
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      if (/already exists|already connected/i.test(msg)) return;
      throw err;
    }
  }

  async disconnectNetwork(network: string, container: string): Promise<void> {
    try {
      await this.docker.getNetwork(network).disconnect({ Container: container, Force: true });
    } catch (err: any) {
      const status = err?.statusCode;
      const msg = String(err?.message ?? err);
      if (status === 403 || status === 404 || /not connected|does not exist|no such/i.test(msg)) return;
      throw err;
    }
  }

  async containerNetworks(id: string): Promise<string[]> {
    const info: any = await this.docker.getContainer(id).inspect();
    return Object.keys(info?.NetworkSettings?.Networks ?? {}).sort();
  }

  // -------------------------------------------------------------------------
  // Backups (ephemeral helpers + exec)
  // -------------------------------------------------------------------------

  async runEphemeral(spec: EphemeralRunSpec): Promise<EphemeralRunResult> {
    await this.ensureImage(spec.image);
    const container = await this.docker.createContainer({
      Image: spec.image,
      Cmd: spec.cmd,
      Env: Object.entries(spec.env ?? {}).map(([k, v]) => `${k}=${v}`),
      Labels: { "home.ephemeral": "true" },
      HostConfig: {
        AutoRemove: false,
        Mounts: (spec.mounts ?? []).map((m) => ({
          Type: m.type,
          Source: m.source,
          Target: m.target,
          ReadOnly: m.readOnly === true,
        })),
      },
    });
    const timeoutMs = spec.timeoutMs ?? 5 * 60_000;
    let timedOut = false;
    const killer = setTimeout(() => {
      timedOut = true;
      void container.kill().catch(() => undefined);
    }, timeoutMs);
    try {
      await container.start();
      const res: any = await container.wait();
      const buf: any = await container.logs({ stdout: true, stderr: true, follow: false });
      const data = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
      const output = demuxDockerLogs(data, false)
        .map((l) => l.text)
        .join("\n")
        .slice(-128 * 1024);
      return { exitCode: timedOut ? 124 : Number(res?.StatusCode ?? 0), output };
    } finally {
      clearTimeout(killer);
      await container.remove({ force: true, v: true }).catch(() => undefined);
    }
  }

  async execInContainer(id: string, cmd: string[], opts: { timeoutMs?: number } = {}): Promise<ExecResult> {
    const container = this.docker.getContainer(id);
    const exec = await container.exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
    const stream: any = await exec.start({ Detach: false });
    const timeoutMs = opts.timeoutMs ?? 60_000;
    const out = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        stream.destroy?.();
        reject(Object.assign(new Error("exec timed out"), { code: "ETIMEDOUT" }));
      }, timeoutMs);
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks));
      });
      stream.on("error", (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    const info: any = await exec.inspect();
    const output = demuxDockerLogs(out, false)
      .map((l) => l.text)
      .join("\n")
      .slice(-64 * 1024);
    return { exitCode: Number(info?.ExitCode ?? 0), output };
  }

  /**
   * `docker attach` with stdin only — writes `data` to the container's pty.
   * The hijacked stream needs a short settle after the write or the bytes can
   * be dropped when the connection closes.
   */
  async sendInput(id: string, data: string): Promise<void> {
    const container = this.docker.getContainer(id);
    const stream: any = await container.attach({ stream: true, stdin: true, stdout: false, stderr: false });
    await new Promise<void>((resolve, reject) => {
      stream.on("error", reject);
      stream.write(data, (err: unknown) => (err ? reject(err) : resolve()));
    });
    await new Promise((r) => setTimeout(r, 400));
    stream.end();
    stream.destroy();
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */
