import { getDocker, type DockerClient } from "@/lib/docker";
import type { ContainerInspectInfo, ContainerMount, ContainerSummary, VolumeInfo } from "@/lib/docker/types";
import { workloadKey } from "@/lib/docker/types";
import type { Db } from "@/lib/db/client";
import { loadProjectDetail } from "@/lib/stacks/service";
import type {
  ProjectStorage,
  StorageContainer,
  StorageMount,
  StorageStackGroup,
  StorageVolume,
} from "./types";

export type * from "./types";

/**
 * Storage view of a project: every container's mounts (docker inspect) and
 * the named volumes they use, with sizes from `docker system df`.
 * `buildProjectStorage` is pure (unit-tested); `loadProjectStorage` does I/O.
 */

const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";
export const DF_TIMEOUT_MS = 15_000;
const OTHER_GROUP = "Other containers";

export interface StorageStackInput {
  id: string;
  name: string;
  composeProject: string;
}

export interface BuildStorageInput {
  stacks: StorageStackInput[];
  /** The project's containers (grouping result). */
  containers: ContainerSummary[];
  /** Inspect result per container id; an Error when inspect failed. */
  inspects: Map<string, ContainerInspectInfo | Error>;
  /** `docker system df` volumes; null when df failed or timed out. */
  dfVolumes: VolumeInfo[] | null;
  docker?: ProjectStorage["docker"];
}

export function toStorageMount(m: ContainerMount): StorageMount {
  return {
    type: m.type,
    name: m.type === "volume" ? (m.name ?? null) : null,
    source: m.source,
    destination: m.destination,
    mode: m.readOnly ? "ro" : "rw",
  };
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

export function buildProjectStorage(input: BuildStorageInput): ProjectStorage {
  const stackByProject = new Map(input.stacks.map((s) => [s.composeProject, s]));
  const groups = new Map<string | null, StorageStackGroup>();
  for (const s of input.stacks) {
    groups.set(s.id, { stackId: s.id, name: s.name, composeProject: s.composeProject, containers: [] });
  }

  // volume name → { project container names, stack id of first user }
  const users = new Map<string, { containers: string[]; stackId: string | null }>();
  let bindMounts = 0;
  let tmpfsMounts = 0;

  for (const c of [...input.containers].sort(byName)) {
    const stackKey = workloadKey(c);
    const stack = stackKey ? stackByProject.get(stackKey) : undefined;
    const key = stack?.id ?? null;
    if (!groups.has(key)) groups.set(key, { stackId: null, name: OTHER_GROUP, composeProject: null, containers: [] });
    const inspected = input.inspects.get(c.id);
    const entry: StorageContainer = {
      id: c.id,
      name: c.name,
      service: c.composeService ?? null,
      state: c.state,
      mounts: [],
    };
    if (inspected instanceof Error) {
      entry.error = inspected.message || "Docker couldn't inspect this container.";
    } else if (inspected) {
      entry.mounts = inspected.mounts.map(toStorageMount).sort((a, b) => a.destination.localeCompare(b.destination));
    }
    for (const m of entry.mounts) {
      if (m.type === "bind") bindMounts++;
      else if (m.type === "tmpfs") tmpfsMounts++;
      else if (m.type === "volume" && m.name) {
        const u = users.get(m.name) ?? { containers: [], stackId: key };
        if (!u.containers.includes(c.name)) u.containers.push(c.name);
        users.set(m.name, u);
      }
    }
    groups.get(key)!.containers.push(entry);
  }

  const df = new Map((input.dfVolumes ?? []).map((v) => [v.name, v]));
  const names = new Set(users.keys());
  // Volumes a stack declared (compose label) that no container mounts right now.
  for (const v of input.dfVolumes ?? []) {
    const label = v.labels?.[COMPOSE_PROJECT_LABEL];
    if (label && stackByProject.has(label)) names.add(v.name);
  }

  const volumes: StorageVolume[] = [...names].map((name) => {
    const info = df.get(name);
    const u = users.get(name);
    const label = info?.labels?.[COMPOSE_PROJECT_LABEL];
    const containers = u?.containers ?? [];
    const refCount = typeof info?.refCount === "number" ? info.refCount : -1;
    return {
      name,
      driver: info?.driver ?? "local",
      mountpoint: info?.mountpoint ?? "",
      size: typeof info?.size === "number" && info.size >= 0 ? info.size : -1,
      createdAt: info?.createdAt ?? null,
      stackId: (label ? stackByProject.get(label)?.id : undefined) ?? u?.stackId ?? null,
      containers,
      refCount,
      sharedOutside: refCount >= 0 && refCount > containers.length,
      unused: containers.length === 0,
    };
  });
  const stackOrder = new Map(input.stacks.map((s, i) => [s.id, i]));
  volumes.sort((a, b) => {
    const sa = a.stackId ? (stackOrder.get(a.stackId) ?? 999) : 1000;
    const sb = b.stackId ? (stackOrder.get(b.stackId) ?? 999) : 1000;
    return sa - sb || a.name.localeCompare(b.name);
  });

  const known = volumes.filter((v) => v.size >= 0);
  // Stacks first (in project order), then "Other containers".
  const ordered = [...input.stacks.map((s) => groups.get(s.id)!), ...(groups.has(null) ? [groups.get(null)!] : [])];
  return {
    stacks: ordered,
    volumes,
    totals: {
      volumes: volumes.length,
      bytes: known.reduce((sum, v) => sum + v.size, 0),
      unknownSizes: volumes.length - known.length,
      bindMounts,
      tmpfsMounts,
    },
    sizesAvailable: input.dfVolumes !== null,
    docker: input.docker ?? { reachable: true },
  };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Timed out")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (err) => {
        clearTimeout(t);
        reject(err);
      },
    );
  });
}

export interface StorageDeps {
  db?: Db;
  docker?: DockerClient;
  dfTimeoutMs?: number;
}

export async function loadProjectStorage(idOrSlug: string, deps: StorageDeps = {}): Promise<ProjectStorage> {
  const docker = deps.docker ?? getDocker();
  const detail = await loadProjectDetail(idOrSlug, { db: deps.db, docker });
  const stacks = detail.stacks.map((s) => ({ id: s.id, name: s.name, composeProject: s.composeProject }));
  const containers = detail.group?.containers ?? [];
  if (!detail.docker.reachable) {
    return buildProjectStorage({ stacks, containers: [], inspects: new Map(), dfVolumes: null, docker: detail.docker });
  }

  const [inspectEntries, dfVolumes] = await Promise.all([
    Promise.all(
      containers.map(async (c) => {
        try {
          return [c.id, await docker.inspectContainer(c.id)] as const;
        } catch (err) {
          return [c.id, err instanceof Error ? err : new Error(String(err))] as const;
        }
      }),
    ),
    withTimeout(docker.diskUsage(), deps.dfTimeoutMs ?? DF_TIMEOUT_MS)
      .then((df) => df.volumes)
      .catch(() => null),
  ]);

  return buildProjectStorage({
    stacks,
    containers,
    inspects: new Map<string, ContainerInspectInfo | Error>(inspectEntries),
    dfVolumes,
    docker: detail.docker,
  });
}
