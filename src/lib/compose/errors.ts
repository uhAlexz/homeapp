import type { ComposeError } from "./parse";
import { CLI_MISSING_HINT } from "./runner";

/**
 * Map raw `docker compose` output (stderr + stdout tail) to a structured error.
 * Pure: unit-tested with fixture strings.
 */

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;

function clean(output: string): string {
  return output.replace(ANSI_RE, "").replace(/\r/g, "");
}

function lastMeaningfulLine(output: string): string {
  const lines = clean(output)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^(#\d+|\[\+\]|Container .* (Creating|Created|Starting|Started|Stopping|Stopped|Waiting|Healthy|Running|Recreate|Recreated)$|Network .* (Creating|Created)$|Volume .* (Creating|Created)$)/.test(l));
  const errLine = [...lines].reverse().find((l) => /error|failed|invalid|denied|not found|cannot|unable/i.test(l));
  return (errLine ?? lines[lines.length - 1] ?? "").replace(/^(Error response from daemon:|Error:|error:)\s*/i, "");
}

export function mapComposeError(
  rawOutput: string,
  ctx: { exitCode?: number | null; spawnErrorCode?: string; composePath?: string } = {},
): ComposeError {
  const output = clean(rawOutput);

  if (ctx.spawnErrorCode === "ENOENT") {
    return {
      code: "cli_missing",
      message: "The Docker CLI is not installed where Home is running.",
      hint: CLI_MISSING_HINT,
    };
  }

  if (/'compose' is not a docker command|unknown command "compose"|unknown shorthand flag: 'p' in -p|docker: unknown command: docker compose/i.test(output)) {
    return {
      code: "compose_missing",
      message: "The Docker Compose plugin is not installed.",
      hint: CLI_MISSING_HINT,
    };
  }

  if (/permission denied while trying to connect to the docker (daemon|API)/i.test(output)) {
    return {
      code: "daemon_permission",
      message: "Home is not allowed to talk to the Docker daemon.",
      hint: "Run the Home container as root or add its user to the docker group (the socket's group id), then try again.",
    };
  }

  if (/Cannot connect to the Docker daemon|error during connect|Is the docker daemon running|docker daemon is not running|dial unix .*docker\.sock: connect: no such file/i.test(output)) {
    return {
      code: "daemon_unreachable",
      message: "Docker is not reachable.",
      hint: "Make sure Docker is running and /var/run/docker.sock is mounted into the Home container.",
    };
  }

  const portMatch =
    /Bind for (?:\[[^\]]*\]|[^\s:]*):(\d+) failed: port is already allocated/i.exec(output) ??
    /listen (?:tcp|udp)[46]? (?:\[[^\]]*\]|[^\s:]*):(\d+): bind: address already in use/i.exec(output) ??
    /ports are not available: exposing port (?:TCP|UDP) [^\s:]*:(\d+)/i.exec(output);
  if (portMatch || /port is already allocated|address already in use/i.test(output)) {
    const port = portMatch?.[1];
    return {
      code: "port_in_use",
      message: port ? `Port ${port} is already in use on the host.` : "A published port is already in use on the host.",
      hint: port
        ? `Another container or program is using port ${port}. Change the published port in the compose file (e.g. "${Number(port) + 1}:…") or stop whatever uses ${port}, then deploy again.`
        : "Change the published port in the compose file or stop whatever uses it, then deploy again.",
    };
  }

  const denied = /pull access denied for ([^\s,]+)/i.exec(output);
  if (denied || /requested access to the resource is denied|unauthorized: authentication required/i.test(output)) {
    const image = denied?.[1];
    return {
      code: "image_access_denied",
      message: image ? `Docker could not pull ${image}: access denied.` : "Docker could not pull an image: access denied.",
      hint: "Check the image name for typos. If the image is private, run docker login for that registry on the host.",
    };
  }

  const notFound =
    /manifest for ([^\s]+) not found/i.exec(output) ??
    /([^\s"]+): not found: manifest unknown/i.exec(output) ??
    /failed to resolve reference "([^"]+)"/i.exec(output);
  if (notFound || /manifest unknown/i.test(output)) {
    const image = notFound?.[1];
    return {
      code: "image_not_found",
      message: image ? `The image ${image} does not exist on the registry.` : "An image or tag does not exist on the registry.",
      hint: "Check the image name and tag (for example on Docker Hub or the project's docs) and update the compose file.",
    };
  }

  const conflict = /Conflict\. The container name "\/?([^"]+)" is already in use/i.exec(output);
  if (conflict) {
    return {
      code: "name_conflict",
      message: `A container named ${conflict[1]} already exists.`,
      hint: `Remove or rename the existing ${conflict[1]} container, or change container_name in the compose file.`,
    };
  }

  if (/no configuration file provided|open .*: (no such file or directory|The system cannot find the file)/i.test(output)) {
    return {
      code: "file_missing",
      message: ctx.composePath ? `The compose file ${ctx.composePath} was not found.` : "The compose file was not found.",
      hint: "Check that the file still exists, or point the stack at its new location.",
    };
  }

  const yamlLine = /yaml: line (\d+):\s*(.+)/i.exec(output) ?? /line (\d+)(?:, column \d+)?:\s*(.+)/i.exec(output);
  const validating = /validating ([^:]+): (.+)/i.exec(output);
  const invalidMsg =
    /(services\.[^\s]+ (?:Additional property .+ is not allowed|must be .+|is required|.+ is invalid.*))/i.exec(output) ??
    /(service "[^"]+" (?:refers to undefined|depends on undefined|has neither an image nor a build context).*)/i.exec(output) ??
    /(invalid compose project|Non-string key|mapping values are not allowed|did not find expected key|found character that cannot start any token|undefined (?:volume|network|secret|config) .+)/i.exec(output);
  if (yamlLine || validating || invalidMsg) {
    const line = yamlLine ? Number(yamlLine[1]) : undefined;
    const detail = (yamlLine?.[2] ?? validating?.[2] ?? invalidMsg?.[1] ?? "").trim();
    return {
      code: "invalid_compose",
      message: `The compose file is invalid${line ? ` (line ${line})` : ""}: ${detail}`,
      hint: "Fix the compose file and deploy again.",
      ...(line ? { line } : {}),
    };
  }

  const last = lastMeaningfulLine(output);
  return {
    code: "compose_failed",
    message: last
      ? `docker compose failed: ${last}`
      : `docker compose exited with code ${ctx.exitCode ?? "unknown"}.`,
    hint: "Open the deployment log for the full output.",
  };
}
