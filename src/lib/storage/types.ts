/** Client-safe shapes of GET /api/projects/[id]/storage. No server imports. */

export type StorageMountType = "volume" | "bind" | "tmpfs" | "other";

export interface StorageMount {
  type: StorageMountType;
  /** Volume name (type "volume"); null otherwise. */
  name: string | null;
  /** Host path (bind), volume mountpoint (volume), "" (tmpfs). */
  source: string;
  destination: string;
  mode: "rw" | "ro";
}

export interface StorageContainer {
  id: string;
  name: string;
  service: string | null;
  state: string;
  mounts: StorageMount[];
  /** Set when `docker inspect` failed for this container. */
  error?: string;
}

export interface StorageStackGroup {
  /** null for manually assigned containers that belong to no stack. */
  stackId: string | null;
  name: string;
  composeProject: string | null;
  containers: StorageContainer[];
}

export interface StorageVolume {
  name: string;
  driver: string;
  mountpoint: string;
  /** Bytes; -1 when Docker doesn't know (or `docker system df` failed). */
  size: number;
  createdAt: string | null;
  /** Stack the volume belongs to (compose label or the containers using it). */
  stackId: string | null;
  /** Names of this project's containers that mount it. */
  containers: string[];
  /** Containers anywhere on the host referencing it (-1 unknown). */
  refCount: number;
  /** Some containers outside this project mount it too. */
  sharedOutside: boolean;
  /** Declared by a stack (compose label) but mounted by no container right now. */
  unused: boolean;
}

export interface ProjectStorage {
  stacks: StorageStackGroup[];
  volumes: StorageVolume[];
  totals: {
    volumes: number;
    /** Sum of known volume sizes. */
    bytes: number;
    /** Volumes whose size is unknown (not included in `bytes`). */
    unknownSizes: number;
    bindMounts: number;
    tmpfsMounts: number;
  };
  /** False when `docker system df` failed or timed out (all sizes are -1). */
  sizesAvailable: boolean;
  docker: { reachable: boolean; message?: string };
}
