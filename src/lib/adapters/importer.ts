import type { ModuleAdapter } from "./common";

export type ImporterSource = "dokploy" | "umbrel";

export interface ImporterConfig {
  source: ImporterSource;
  baseUrl?: string;
  apiToken?: string;
  /** Local data directory of the source install (e.g. umbrel's app-data). */
  dataPath?: string;
}

export interface DiscoveredApp {
  /** Identifier in the source system. */
  externalId: string;
  name: string;
  kind: "compose" | "application" | "database" | "umbrel-app";
  composeYaml?: string;
  env: Record<string, string>;
  volumes: string[];
  domains: string[];
  /**
   * Dokploy: name of the source project the app belongs to — apps sharing it
   * land as stacks inside one Home project. Absent for flat sources (Umbrel).
   */
  projectName?: string;
  /**
   * Dokploy: the workload identity on the Docker host — the compose project
   * label for compose apps, the swarm service name for swarm apps.
   */
  appName?: string;
  /** Dokploy compose apps: compose file path on the Docker host (a `local` stack). */
  composePath?: string;
  /** Per-app caveat shown in the plan and result (e.g. path not mounted into Home). */
  warning?: string;
}

export interface ImportPlan {
  source: ImporterSource;
  apps: DiscoveredApp[];
  warnings: string[];
}

export interface ImportResult {
  created: { externalId: string; projectId: string }[];
  skipped: { externalId: string; reason: string }[];
  /** Post-import notes (e.g. mount a host path into Home to enable file access). */
  hints?: string[];
}

export interface ImportApplyOptions {
  selectedIds: string[];
  targetDir: string;
  dryRun?: boolean;
}

export interface ImporterAdapter extends ModuleAdapter<ImporterConfig> {
  readonly source: ImporterSource;
  /** Whether the source is reachable / installed. */
  detect(): Promise<boolean>;
  scan(): Promise<ImportPlan>;
  apply(plan: ImportPlan, opts: ImportApplyOptions): Promise<ImportResult>;
}
