import type { ComposeError, ComposeErrorCode, ComposeModel } from "./parse";

export type { ComposeError, ComposeErrorCode, ComposeModel } from "./parse";

/** What a runner needs to know about a stack. */
export interface ComposeTarget {
  /** Docker label com.docker.compose.project (`-p`). */
  composeProject: string;
  /** Absolute path to the compose file (`-f`); its directory is the project directory. */
  composePath: string;
  /**
   * `--project-directory` override — the HOST-side stack dir for managed
   * stacks when Home runs in a container. Relative bind sources (`./data`)
   * resolve against the project dir on the daemon host, so without this
   * they'd land in a phantom dir the container can't see.
   */
  projectDirectory?: string;
}

export interface ComposeLogLine {
  /** ISO timestamp. */
  ts: string;
  stream: "stdout" | "stderr";
  text: string;
}

export interface ComposeRunOptions {
  signal?: AbortSignal;
  onLog?: (line: ComposeLogLine) => void;
}

export interface ComposeUpOptions extends ComposeRunOptions {
  /** `--remove-orphans` (default true). */
  removeOrphans?: boolean;
}

export interface ComposeDownOptions extends ComposeRunOptions {
  /** `--volumes`: also remove named volumes declared by the stack. */
  volumes?: boolean;
  removeOrphans?: boolean;
}

export type ComposeConfigResult =
  | { ok: true; model: ComposeModel }
  | { ok: false; error: ComposeError };

export interface ComposeRunner {
  readonly mode: "cli" | "mock";
  /** Validate + parse the stack (`docker compose config`). Never throws for invalid files. */
  config(target: ComposeTarget, opts?: ComposeRunOptions): Promise<ComposeConfigResult>;
  /** `up -d [--remove-orphans]`. Throws ComposeRunError. */
  up(target: ComposeTarget, opts?: ComposeUpOptions): Promise<void>;
  down(target: ComposeTarget, opts?: ComposeDownOptions): Promise<void>;
  pull(target: ComposeTarget, opts?: ComposeRunOptions): Promise<void>;
  restart(target: ComposeTarget, opts?: ComposeRunOptions): Promise<void>;
}

export class ComposeRunError extends Error implements ComposeError {
  readonly code: ComposeErrorCode;
  readonly hint?: string;
  readonly line?: number;
  /** Tail of the command output, for logs (never shown as the primary message). */
  readonly output?: string;

  constructor(err: ComposeError & { output?: string }) {
    super(err.message);
    this.name = "ComposeRunError";
    this.code = err.code;
    this.hint = err.hint;
    this.line = err.line;
    this.output = err.output;
  }

  toJSON(): ComposeError {
    return {
      code: this.code,
      message: this.message,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.line ? { line: this.line } : {}),
    };
  }
}

export function isComposeRunError(err: unknown): err is ComposeRunError {
  return err instanceof ComposeRunError;
}

export const CLI_MISSING_HINT =
  "Install the Docker CLI with the compose plugin in the Home container (see Dockerfile).";
