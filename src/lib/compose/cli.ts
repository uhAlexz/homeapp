import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { mapComposeError } from "./errors";
import { parseCompose } from "./parse";
import {
  ComposeRunError,
  type ComposeConfigResult,
  type ComposeDownOptions,
  type ComposeLogLine,
  type ComposeRunOptions,
  type ComposeRunner,
  type ComposeTarget,
  type ComposeUpOptions,
} from "./runner";

export const COMPOSE_TIMEOUT_MS = 15 * 60_000;
const KILL_GRACE_MS = 5_000;
const OUTPUT_TAIL_BYTES = 64_000;

export interface ComposeBinary {
  command: string;
  /** Leading args, e.g. ["compose"] for the plugin, [] for docker-compose v1. */
  prefix: string[];
  /** v1 has no `config --format json`. */
  legacy: boolean;
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  spawnErrorCode?: string;
  timedOut: boolean;
  aborted: boolean;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onLine?: (stream: "stdout" | "stderr", text: string) => void;
  env?: NodeJS.ProcessEnv;
}

/** Spawn without a shell, stream lines, enforce timeout + abort. */
export function execCommand(command: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const pending = { stdout: "", stderr: "" };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ code: null, stdout: "", stderr: String(err), spawnErrorCode: (err as NodeJS.ErrnoException).code, timedOut: false, aborted: false });
      return;
    }

    const kill = () => {
      if (child.exitCode !== null || child.killed) return;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, KILL_GRACE_MS).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs ?? COMPOSE_TIMEOUT_MS);
    timer.unref?.();

    const onAbort = () => {
      aborted = true;
      kill();
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    const handle = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stream === "stdout") stdout = (stdout + text).slice(-OUTPUT_TAIL_BYTES);
      else stderr = (stderr + text).slice(-OUTPUT_TAIL_BYTES);
      const parts = (pending[stream] + text).split(/\r?\n|\r/);
      pending[stream] = parts.pop() ?? "";
      for (const line of parts) if (line.trim()) opts.onLine?.(stream, line);
    };
    child.stdout?.on("data", handle("stdout"));
    child.stderr?.on("data", handle("stderr"));

    const finish = (code: number | null, spawnErrorCode?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      for (const s of ["stdout", "stderr"] as const) if (pending[s].trim()) opts.onLine?.(s, pending[s]);
      resolve({ code, stdout, stderr, spawnErrorCode, timedOut, aborted });
    };
    child.on("error", (err: NodeJS.ErrnoException) => finish(null, err.code));
    child.on("close", (code) => finish(code));
  });
}

const globalForCli = globalThis as unknown as { __homeComposeBinary?: ComposeBinary };

/** `docker compose version`, falling back to `docker-compose version`. Cached on success. */
export async function detectComposeBinary(exec: typeof execCommand = execCommand): Promise<ComposeBinary> {
  if (globalForCli.__homeComposeBinary) return globalForCli.__homeComposeBinary;
  const plugin = await exec("docker", ["compose", "version"], { timeoutMs: 15_000 });
  if (plugin.code === 0) {
    return (globalForCli.__homeComposeBinary = { command: "docker", prefix: ["compose"], legacy: false });
  }
  const v1 = await exec("docker-compose", ["version"], { timeoutMs: 15_000 });
  if (v1.code === 0) {
    return (globalForCli.__homeComposeBinary = { command: "docker-compose", prefix: [], legacy: true });
  }
  const err = mapComposeError(plugin.stderr + plugin.stdout, {
    exitCode: plugin.code,
    spawnErrorCode: plugin.spawnErrorCode,
  });
  throw new ComposeRunError(
    err.code === "compose_failed"
      ? { code: "compose_missing", message: "The Docker Compose plugin is not available.", hint: "Install the Docker CLI with the compose plugin in the Home container (see Dockerfile)." }
      : err,
  );
}

export class CliComposeRunner implements ComposeRunner {
  readonly mode = "cli" as const;

  constructor(
    private readonly opts: { exec?: typeof execCommand; binary?: ComposeBinary; timeoutMs?: number } = {},
  ) {}

  private async binary(): Promise<ComposeBinary> {
    return this.opts.binary ?? detectComposeBinary(this.opts.exec);
  }

  /** Build the argv for a compose subcommand. Exported for tests via `buildArgs`. */
  buildArgs(bin: ComposeBinary, target: ComposeTarget, sub: string[]): string[] {
    const dir = target.projectDirectory ?? path.dirname(target.composePath);
    return [
      ...bin.prefix,
      "--ansi",
      "never",
      "-p",
      target.composeProject,
      "-f",
      target.composePath,
      "--project-directory",
      dir,
      ...sub,
    ];
  }

  private async run(target: ComposeTarget, sub: string[], opts: ComposeRunOptions = {}): Promise<ExecResult> {
    if (!existsSync(target.composePath)) {
      throw new ComposeRunError({
        code: "file_missing",
        message: `The compose file ${target.composePath} was not found.`,
        hint: "Check that the file still exists, or point the stack at its new location.",
      });
    }
    const bin = await this.binary();
    const args = this.buildArgs(bin, target, sub);
    const exec = this.opts.exec ?? execCommand;
    const log = (stream: ComposeLogLine["stream"], text: string) =>
      opts.onLog?.({ ts: new Date().toISOString(), stream, text });
    log("stdout", `$ ${bin.command} ${args.join(" ")}`);
    const res = await exec(bin.command, args, {
      cwd: path.dirname(target.composePath),
      timeoutMs: this.opts.timeoutMs ?? COMPOSE_TIMEOUT_MS,
      signal: opts.signal,
      onLine: log,
      env: { ...process.env, COMPOSE_ANSI: "never", COMPOSE_PROGRESS: "plain", COMPOSE_MENU: "false" },
    });
    if (res.aborted) {
      throw new ComposeRunError({ code: "cancelled", message: "The command was cancelled." });
    }
    if (res.timedOut) {
      throw new ComposeRunError({
        code: "timeout",
        message: "docker compose did not finish within 15 minutes and was stopped.",
        hint: "Large image pulls can take long on slow connections. Try pulling again, or check the registry is reachable.",
      });
    }
    if (res.code !== 0) {
      throw new ComposeRunError({
        ...mapComposeError(res.stderr + "\n" + res.stdout, {
          exitCode: res.code,
          spawnErrorCode: res.spawnErrorCode,
          composePath: target.composePath,
        }),
        output: (res.stderr + res.stdout).slice(-4000),
      });
    }
    return res;
  }

  async config(target: ComposeTarget, opts: ComposeRunOptions = {}): Promise<ComposeConfigResult> {
    try {
      const bin = await this.binary();
      const res = await this.run(target, bin.legacy ? ["config"] : ["config", "--format", "json"], {
        signal: opts.signal,
        // config prints the whole resolved file; only surface stderr lines.
        onLog: (l) => {
          if (l.stream === "stderr" || l.text.startsWith("$ ")) opts.onLog?.(l);
        },
      });
      const parsed = parseCompose(res.stdout);
      if (!parsed.ok) return parsed;
      return { ok: true, model: parsed.model };
    } catch (err) {
      if (err instanceof ComposeRunError) return { ok: false, error: err.toJSON() };
      throw err;
    }
  }

  async up(target: ComposeTarget, opts: ComposeUpOptions = {}): Promise<void> {
    await this.run(target, ["up", "-d", ...(opts.removeOrphans === false ? [] : ["--remove-orphans"])], opts);
  }

  async down(target: ComposeTarget, opts: ComposeDownOptions = {}): Promise<void> {
    await this.run(
      target,
      ["down", ...(opts.volumes ? ["--volumes"] : []), ...(opts.removeOrphans === false ? [] : ["--remove-orphans"])],
      opts,
    );
  }

  async pull(target: ComposeTarget, opts: ComposeRunOptions = {}): Promise<void> {
    await this.run(target, ["pull"], opts);
  }

  async restart(target: ComposeTarget, opts: ComposeRunOptions = {}): Promise<void> {
    await this.run(target, ["restart"], opts);
  }
}
