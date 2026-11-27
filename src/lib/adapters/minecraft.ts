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
