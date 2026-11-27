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
}

export interface ImportPlan {
  source: ImporterSource;
  apps: DiscoveredApp[];
  warnings: string[];
}

export interface ImportResult {
  created: { externalId: string; projectId: string }[];
  skipped: { externalId: string; reason: string }[];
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
