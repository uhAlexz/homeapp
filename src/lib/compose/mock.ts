import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { parseEnv } from "@/lib/projects/env-file";
import { mapComposeError } from "./errors";
import { parseCompose, type ComposeModel, type ComposeServiceInfo } from "./parse";
import {
  ComposeRunError,
  type ComposeConfigResult,
  type ComposeDownOptions,
  type ComposeRunOptions,
  type ComposeRunner,
  type ComposeTarget,
  type ComposeUpOptions,
} from "./runner";

export interface MockComposeRunnerOptions {
  docker?: MockDockerClient;
  /** Delay between simulated progress steps (ms). Default 120; tests use 0. */
  stepDelayMs?: number;
}

/** Image names that simulate registry failures in demo mode. */
const DENIED_RE = /(^|\/)(doesnotexist|private-image)[^/]*$/i;
const MISSING_TAG_RE = /:does-not-exist$/i;

/**
 * Demo-mode runner: parses the compose file with `yaml`, then creates,
 * replaces and removes containers in the mock Docker client with real compose
 * labels, emitting docker-compose-like progress lines.
 */
export class MockComposeRunner implements ComposeRunner {
  readonly mode = "mock" as const;
  private readonly delay: number;

  constructor(private readonly opts: MockComposeRunnerOptions = {}) {
    this.delay = opts.stepDelayMs ?? 120;
  }

  private get docker(): MockDockerClient {
    return this.opts.docker ?? getMockDocker();
  }

  private async step(opts: ComposeRunOptions, text: string, stream: "stdout" | "stderr" = "stderr"): Promise<void> {
    if (opts.signal?.aborted) {
      throw new ComposeRunError({ code: "cancelled", message: "The command was cancelled." });
    }
    opts.onLog?.({ ts: new Date().toISOString(), stream, text });
    if (this.delay > 0) await new Promise((r) => setTimeout(r, this.delay));
    if (opts.signal?.aborted) {
      throw new ComposeRunError({ code: "cancelled", message: "The command was cancelled." });
    }
  }

  private async load(target: ComposeTarget): Promise<ComposeConfigResult> {
    let text: string;
    try {
      text = await fs.readFile(target.composePath, "utf8");
    } catch {
      return {
        ok: false,
        error: {
          code: "file_missing",
          message: `The compose file ${target.composePath} was not found.`,
          hint: "Check that the file still exists, or point the stack at its new location.",
        },
      };
    }
    const envText = await fs.readFile(path.join(path.dirname(target.composePath), ".env"), "utf8").catch(() => "");
    const env = Object.fromEntries(parseEnv(envText).map((e) => [e.key, e.value]));
    return parseCompose(text, { env });
  }

  private async model(target: ComposeTarget): Promise<ComposeModel> {
    const res = await this.load(target);
    if (!res.ok) throw new ComposeRunError(res.error);
    return res.model;
  }

  private imageOf(target: ComposeTarget, s: ComposeServiceInfo): string {
    return s.image ?? `${target.composeProject}-${s.name}:latest`;
  }

  async config(target: ComposeTarget): Promise<ComposeConfigResult> {
    return this.load(target);
  }

  private async pullImages(target: ComposeTarget, model: ComposeModel, opts: ComposeRunOptions, onlyMissing: boolean) {
    for (const s of model.services) {
      const image = this.imageOf(target, s);
      if (s.build && !s.image) {
        await this.step(opts, ` ${s.name} Skipped - No image to be pulled`);
        continue;
      }
      if (onlyMissing && this.docker.hasImage(image)) continue;
      await this.step(opts, ` ${s.name} Pulling`);
      if (DENIED_RE.test(image.split(":")[0])) {
        const msg = `Error response from daemon: pull access denied for ${image.split(":")[0]}, repository does not exist or may require 'docker login': denied: requested access to the resource is denied`;
        opts.onLog?.({ ts: new Date().toISOString(), stream: "stderr", text: ` ${s.name} ${msg}` });
        throw new ComposeRunError({ ...mapComposeError(msg), output: msg });
      }
      if (MISSING_TAG_RE.test(image)) {
        const msg = `Error response from daemon: manifest for ${image} not found: manifest unknown: manifest unknown`;
        opts.onLog?.({ ts: new Date().toISOString(), stream: "stderr", text: ` ${s.name} ${msg}` });
        throw new ComposeRunError({ ...mapComposeError(msg), output: msg });
      }
      if (this.docker.hasImage(image)) {
        await this.step(opts, ` ${s.name} Pulled`);
        continue;
      }
      const layers = [0, 1, 2].map((i) =>
        createHash("sha256").update(`${image}#${i}`).digest("hex").slice(0, 12),
      );
      for (const l of layers) await this.step(opts, `   ${l} Pulling fs layer`);
      for (const l of layers) await this.step(opts, `   ${l} Download complete`);
      for (const l of layers) await this.step(opts, `   ${l} Pull complete`);
      this.docker.ensureImage(image);
      await this.step(opts, ` ${s.name} Pulled`);
    }
  }

  async pull(target: ComposeTarget, opts: ComposeRunOptions = {}): Promise<void> {
    const model = await this.model(target);
    await this.pullImages(target, model, opts, false);
  }

  async up(target: ComposeTarget, opts: ComposeUpOptions = {}): Promise<void> {
    const model = await this.model(target);
    const project = target.composeProject;
    await this.pullImages(target, model, opts, true);

    const before = new Set(this.docker.composeProjectContainers(project).map((c) => c.composeService));
    await this.step(opts, ` Network ${project}_default  Creating`);
    await this.step(opts, ` Network ${project}_default  Created`);
    for (const v of model.volumes) {
      await this.step(opts, ` Volume "${project}_${v}"  Creating`);
      await this.step(opts, ` Volume "${project}_${v}"  Created`);
    }
    let result;
    try {
      result = this.docker.upsertComposeProject(
        project,
        model.services.map((s) => ({
          name: s.name,
          image: this.imageOf(target, s),
          containerName: s.containerName,
          ports: s.ports.map((p) => ({ published: p.published, target: p.target, protocol: p.protocol })),
          volumes: s.volumes
            .filter((v) => v.type === "volume" && v.source)
            .map((v) => `${project}_${v.source}`),
        })),
        target.composePath,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.onLog?.({ ts: new Date().toISOString(), stream: "stderr", text: msg });
      throw new ComposeRunError({ ...mapComposeError(msg), output: msg });
    }
    for (const name of result.removed) {
      await this.step(opts, ` Container ${name}  Removing`);
      await this.step(opts, ` Container ${name}  Removed`);
    }
    for (const s of model.services) {
      const name = s.containerName || `${project}-${s.name}-1`;
      if (before.has(s.name)) {
        await this.step(opts, ` Container ${name}  Recreate`);
        await this.step(opts, ` Container ${name}  Recreated`);
      } else {
        await this.step(opts, ` Container ${name}  Creating`);
        await this.step(opts, ` Container ${name}  Created`);
      }
    }
    for (const s of model.services) {
      const name = s.containerName || `${project}-${s.name}-1`;
      await this.step(opts, ` Container ${name}  Starting`);
      await this.step(opts, ` Container ${name}  Started`);
    }
  }

  async down(target: ComposeTarget, opts: ComposeDownOptions = {}): Promise<void> {
    const project = target.composeProject;
    const containers = this.docker.composeProjectContainers(project);
    for (const c of containers) await this.step(opts, ` Container ${c.name}  Stopping`);
    for (const c of containers) await this.step(opts, ` Container ${c.name}  Stopped`);
    for (const c of containers) await this.step(opts, ` Container ${c.name}  Removing`);
    const removed = this.docker.removeComposeProject(project, { volumes: opts.volumes });
    for (const c of containers) await this.step(opts, ` Container ${c.name}  Removed`);
    for (const v of removed.volumes) await this.step(opts, ` Volume ${v}  Removed`);
    await this.step(opts, ` Network ${project}_default  Removing`);
    await this.step(opts, ` Network ${project}_default  Removed`);
  }

  async restart(target: ComposeTarget, opts: ComposeRunOptions = {}): Promise<void> {
    const containers = this.docker.composeProjectContainers(target.composeProject);
    for (const c of containers) await this.step(opts, ` Container ${c.name}  Restarting`);
    this.docker.restartComposeProject(target.composeProject);
    for (const c of containers) await this.step(opts, ` Container ${c.name}  Started`);
  }
}
