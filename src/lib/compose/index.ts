import { isDemoMode } from "@/lib/docker";
import { CliComposeRunner } from "./cli";
import { MockComposeRunner } from "./mock";
import type { ComposeRunner } from "./runner";

export * from "./runner";
export { mapComposeError } from "./errors";
export { parseCompose, interpolate, normalizeComposeProjectName } from "./parse";
export type { ComposeModel, ComposeServiceInfo, ComposePort, ComposeVolumeMount } from "./parse";

const globalForRunner = globalThis as unknown as {
  __homeComposeRunner?: ComposeRunner;
  __homeComposeRunnerOverride?: ComposeRunner;
};

/** Mock runner in HOME_DEMO_MODE, otherwise the docker compose CLI. */
export function getComposeRunner(): ComposeRunner {
  if (globalForRunner.__homeComposeRunnerOverride) return globalForRunner.__homeComposeRunnerOverride;
  const wantMock = isDemoMode();
  const current = globalForRunner.__homeComposeRunner;
  if (current && (current.mode === "mock") === wantMock) return current;
  globalForRunner.__homeComposeRunner = wantMock ? new MockComposeRunner() : new CliComposeRunner();
  return globalForRunner.__homeComposeRunner;
}

/** Test hook: force a runner (pass undefined to reset). */
export function setComposeRunnerForTests(runner: ComposeRunner | undefined): void {
  globalForRunner.__homeComposeRunnerOverride = runner;
}
