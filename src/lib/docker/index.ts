import { getMockDocker } from "./mock";
import { RealDockerClient } from "./real";
import type { DockerClient } from "./types";

export type * from "./types";

declare global {
  var __homeRealDocker: RealDockerClient | undefined;
}

export function isDemoMode(): boolean {
  return process.env.HOME_DEMO_MODE === "true";
}

export function getDocker(): DockerClient {
  if (isDemoMode()) return getMockDocker();
  globalThis.__homeRealDocker ??= new RealDockerClient();
  return globalThis.__homeRealDocker;
}
