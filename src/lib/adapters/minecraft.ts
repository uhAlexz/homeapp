import type { ContainerState } from "../docker/types";
import type { ModuleAdapter } from "./common";

export type MinecraftEdition = "java" | "bedrock";

export type MinecraftServerType = "vanilla" | "paper" | "fabric" | "forge" | "purpur" | "bedrock";

export type MinecraftServerStatus = "running" | "stopped" | "starting" | "crashed";

export interface MinecraftConfig {
  dataDir: string;
  defaultMemoryMb: number;
}

export interface MinecraftServer {
  id: string;
  name: string;
  edition: MinecraftEdition;
  type: MinecraftServerType;
  version: string;
  port: number;
  status: MinecraftServerStatus;
  players: { online: number; max: number };
  memoryMb: number;
  /** Home-generated compose (files live under the stack dir) vs an adopted compose. */
  managed: boolean;
  /**
   * Files-API root for the server dir: "data" for managed stacks;
   * "volumes/<seg>" (the compose volume mounted under the data dir's basename)
   * for adopted stacks.
   */
  filesRoot: string;
  /** itzg JVM_OPTS env, when set. */
  jvmOpts: string | null;
  /** itzg USE_AIKAR_FLAGS env. */
  aikarFlags: boolean;
  /** The compose `command:` line (adopted plain-java servers), when set. */
  command: string | null;
  /** The compose image is an itzg/minecraft-* image — env JVM knobs apply. */
  itzg: boolean;
  /** A compose file exists and can be patched for startup settings. */
  composeEditable: boolean;
  containerId?: string;
}

export interface CreateServerInput {
  name: string;
  edition: MinecraftEdition;
  type: MinecraftServerType;
  /** Game version, or "latest". */
  version: string;
  port?: number;
  memoryMb?: number;
  maxPlayers?: number;
  eula: true;
}

export interface Player {
  name: string;
  uuid: string;
  online: boolean;
  op: boolean;
}

/**
 * A Docker workload that looks like a Minecraft server but isn't owned by a
 * stack yet — the result of `detectMinecraftCandidates`.
 */
export interface MinecraftCandidate {
  /** Workload identity a `local` stack binds: compose project label, swarm service or container name. */
  key: string;
  name: string;
  composeProject: string | null;
  swarmService: string | null;
  /** First compose config file Docker reports, when it reports one (host path). */
  composeConfigFile: string | null;
  /** Single unlabeled container — adoption binds it by name. */
  standalone: boolean;
  containerIds: string[];
  image: string;
  edition: MinecraftEdition;
  /** Published game port, when visible. */
  port: number | null;
  state: ContainerState;
  /** Why this looks like a Minecraft server ("Image …", "Port 25565", "EULA env"). */
  reason: string;
}

export interface MinecraftBackup {
  path: string;
  bytes: number;
  createdAt: string;
}

export interface MinecraftAdapter extends ModuleAdapter<MinecraftConfig> {
  listServers(): Promise<MinecraftServer[]>;
  getServer(id: string): Promise<MinecraftServer | undefined>;
  createServer(input: CreateServerInput): Promise<MinecraftServer>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  restart(id: string): Promise<void>;
  /** Runs a console command and returns its output. */
  sendCommand(id: string, command: string): Promise<string>;
  listPlayers(id: string): Promise<Player[]>;
  backup(id: string): Promise<MinecraftBackup>;
}
