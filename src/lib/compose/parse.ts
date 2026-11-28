import { parseDocument, isMap, isScalar } from "yaml";

/**
 * Pure compose-file parsing shared by the mock runner, the stacks service
 * (validation before writing) and the template wizard. Not a full compose
 * implementation: enough to list services, images, ports and volumes and to
 * reject obviously broken files with line numbers.
 */

export interface ComposePort {
  /** Host port (published); undefined when only the container port is exposed. */
  published?: number;
  target: number;
  protocol: "tcp" | "udp";
  hostIp?: string;
}

export interface ComposeVolumeMount {
  type: "volume" | "bind" | "tmpfs";
  /** Named volume (unprefixed) or host path; undefined for anonymous volumes. */
  source?: string;
  target: string;
  readOnly: boolean;
}

export interface ComposeServiceInfo {
  name: string;
  image: string | null;
  build: boolean;
  containerName: string | null;
  /** Raw `command:` value — string form, or the array joined with spaces. */
  command: string | null;
  ports: ComposePort[];
  volumes: ComposeVolumeMount[];
  environment: Record<string, string>;
  dependsOn: string[];
}

export interface ComposeModel {
  name: string | null;
  services: ComposeServiceInfo[];
  /** Top-level named volumes (unprefixed). */
  volumes: string[];
  networks: string[];
}

export type ComposeErrorCode =
  | "cli_missing"
  | "compose_missing"
  | "daemon_unreachable"
  | "daemon_permission"
  | "port_in_use"
  | "image_access_denied"
  | "image_not_found"
  | "name_conflict"
  | "invalid_compose"
  | "file_missing"
  | "timeout"
  | "cancelled"
  | "compose_failed";

export interface ComposeError {
  code: ComposeErrorCode;
  message: string;
  hint?: string;
  line?: number;
  column?: number;
}

export type ComposeParseResult =
  | { ok: true; model: ComposeModel }
  | { ok: false; error: ComposeError };

const INVALID_HINT = "Fix the compose file and try again.";

function invalid(message: string, line?: number, column?: number): ComposeParseResult {
  return {
    ok: false,
    error: { code: "invalid_compose", message, hint: INVALID_HINT, ...(line ? { line } : {}), ...(column ? { column } : {}) },
  };
}

// ---------------------------------------------------------------------------
// Interpolation: ${VAR}, ${VAR:-default}, ${VAR-default}, ${VAR:?err}, $VAR, $$
// ---------------------------------------------------------------------------

export function interpolate(value: string, env: Record<string, string | undefined>): string {
  return value.replace(
    /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (match, braced: string | undefined, op: string | undefined, arg: string | undefined, bare: string | undefined) => {
      if (match === "$$") return "$";
      const name = braced ?? bare!;
      const v = env[name];
      if (!op) return v ?? "";
      const unsetOrEmpty = v === undefined || (op.startsWith(":") && v === "");
      if (op.endsWith("-")) return unsetOrEmpty ? (arg ?? "") : v!;
      if (op.endsWith("+")) return unsetOrEmpty ? "" : (arg ?? "");
      return v ?? ""; // ? — required; leave validation to compose
    },
  );
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

function toPortNumber(s: string | number | undefined): number | undefined {
  if (s === undefined || s === "") return undefined;
  const n = typeof s === "number" ? s : Number.parseInt(String(s), 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

/** Parse short (`"8080:80/tcp"`, `"127.0.0.1:53:53/udp"`, `"3000"`) or long syntax. Ranges expand. */
export function parsePorts(raw: unknown): ComposePort[] {
  if (!Array.isArray(raw)) return [];
  const out: ComposePort[] = [];
  for (const entry of raw) {
    if (entry && typeof entry === "object") {
      const e = entry as Record<string, unknown>;
      const target = toPortNumber(e.target as number);
      if (!target) continue;
      out.push({
        target,
        published: toPortNumber(e.published as string),
        protocol: e.protocol === "udp" ? "udp" : "tcp",
        ...(typeof e.host_ip === "string" ? { hostIp: e.host_ip } : {}),
      });
      continue;
    }
    if (typeof entry !== "string" && typeof entry !== "number") continue;
    let s = String(entry).trim();
    let protocol: "tcp" | "udp" = "tcp";
    const slash = s.lastIndexOf("/");
    if (slash !== -1) {
      protocol = s.slice(slash + 1).toLowerCase() === "udp" ? "udp" : "tcp";
      s = s.slice(0, slash);
    }
    // IPv6 host ip in brackets: [::1]:8080:80
    let hostIp: string | undefined;
    const v6 = /^\[([^\]]+)\]:(.*)$/.exec(s);
    if (v6) {
      hostIp = v6[1];
      s = v6[2];
    }
    const parts = s.split(":");
    let pub: string | undefined;
    let tgt: string;
    if (parts.length === 1) tgt = parts[0];
    else if (parts.length === 2) [pub, tgt] = parts;
    else {
      hostIp = parts[0];
      pub = parts[1];
      tgt = parts[2];
    }
    const [tStart, tEnd] = tgt.split("-").map((x) => toPortNumber(x));
    const [pStart, pEnd] = (pub ?? "").split("-").map((x) => toPortNumber(x));
    if (!tStart) continue;
    const count = tEnd && tEnd >= tStart ? Math.min(tEnd - tStart + 1, 100) : 1;
    for (let i = 0; i < count; i++) {
      const published = pStart ? (pEnd ? pStart + i : count > 1 ? pStart + i : pStart) : undefined;
      out.push({ target: tStart + i, ...(published ? { published } : {}), protocol, ...(hostIp ? { hostIp } : {}) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Volumes
// ---------------------------------------------------------------------------

function isPathLike(s: string): boolean {
  return s.startsWith("/") || s.startsWith(".") || s.startsWith("~") || /^[A-Za-z]:[\\/]/.test(s);
}

export function parseVolumes(raw: unknown): ComposeVolumeMount[] {
  if (!Array.isArray(raw)) return [];
  const out: ComposeVolumeMount[] = [];
  for (const entry of raw) {
    if (entry && typeof entry === "object") {
      const e = entry as Record<string, unknown>;
      if (typeof e.target !== "string") continue;
      const type = e.type === "bind" ? "bind" : e.type === "tmpfs" ? "tmpfs" : "volume";
      out.push({
        type,
        ...(typeof e.source === "string" && e.source ? { source: e.source } : {}),
        target: e.target,
        readOnly: e.read_only === true,
      });
      continue;
    }
    if (typeof entry !== "string") continue;
    // Windows drive letters contain a colon: C:\data:/data:ro
    const m = /^([A-Za-z]:[\\/][^:]*|[^:]+)(?::([^:]+))?(?::([a-z,]+))?$/.exec(entry.trim());
    if (!m) continue;
    const [, a, b, mode] = m;
    if (!b) {
      out.push({ type: "volume", target: a, readOnly: false });
      continue;
    }
    out.push({
      type: isPathLike(a) ? "bind" : "volume",
      source: a,
      target: b,
      readOnly: (mode ?? "").split(",").includes("ro"),
    });
  }
  return out;
}

function parseEnvironment(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const eq = item.indexOf("=");
      if (eq === -1) out[item] = "";
      else out[item.slice(0, eq)] = item.slice(eq + 1);
    }
  } else if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      out[k] = v === null || v === undefined ? "" : String(v);
    }
  }
  return out;
}

function parseDependsOn(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  if (raw && typeof raw === "object") return Object.keys(raw);
  return [];
}

// ---------------------------------------------------------------------------
// Main parse
// ---------------------------------------------------------------------------

export const SERVICE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export interface ParseComposeOptions {
  /** Variables for ${VAR} interpolation (typically the stack's .env). */
  env?: Record<string, string | undefined>;
}

export function parseCompose(text: string, opts: ParseComposeOptions = {}): ComposeParseResult {
  if (!text.trim()) return invalid("The compose file is empty.");
  const doc = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    const err = doc.errors[0];
    const pos = err.linePos?.[0];
    const msg = err.message.split("\n")[0].replace(/ at line \d+, column \d+:?$/, "");
    return invalid(`Invalid YAML${pos ? ` at line ${pos.line}` : ""}: ${msg}`, pos?.line, pos?.col);
  }
  if (!isMap(doc.contents)) return invalid("The compose file must be a YAML mapping with a top-level services key.");

  const root = doc.toJS({ maxAliasCount: 100 }) as Record<string, unknown>;
  /** Line of the key at `pathKeys` (falls back to the value node). */
  const lineOf = (pathKeys: (string | number)[]): number | undefined => {
    const parentPath = pathKeys.slice(0, -1);
    const last = pathKeys[pathKeys.length - 1];
    const parent = parentPath.length === 0 ? doc.contents : doc.getIn(parentPath, true);
    let offset: number | undefined;
    if (isMap(parent)) {
      const pair = parent.items.find((p) => (isScalar(p.key) ? p.key.value : p.key) === last);
      offset = (pair?.key as { range?: [number, number, number] } | undefined)?.range?.[0];
    }
    if (offset === undefined) {
      offset = (doc.getIn(pathKeys, true) as { range?: [number, number, number] } | undefined)?.range?.[0];
    }
    if (offset === undefined) return undefined;
    return text.slice(0, offset).split("\n").length;
  };

  const servicesRaw = root.services;
  if (servicesRaw === undefined || servicesRaw === null) {
    return invalid("The compose file has no services. Add at least one service under services:.");
  }
  if (typeof servicesRaw !== "object" || Array.isArray(servicesRaw)) {
    return invalid("services must be a mapping of service names to definitions.", lineOf(["services"]));
  }
  const entries = Object.entries(servicesRaw as Record<string, unknown>);
  if (entries.length === 0) {
    return invalid("The compose file has no services. Add at least one service under services:.", lineOf(["services"]));
  }

  const env = opts.env ?? {};
  const str = (v: unknown): string | null => (typeof v === "string" ? interpolate(v, env) : typeof v === "number" ? String(v) : null);

  const services: ComposeServiceInfo[] = [];
  for (const [name, def] of entries) {
    if (!SERVICE_NAME_RE.test(name)) {
      return invalid(`Service name "${name}" is invalid. Use letters, numbers, dots, dashes and underscores.`, lineOf(["services", name]));
    }
    if (!def || typeof def !== "object" || Array.isArray(def)) {
      return invalid(`Service "${name}" must be a mapping (image, ports, volumes…).`, lineOf(["services", name]));
    }
    const d = def as Record<string, unknown>;
    const image = str(d.image);
    const build = d.build !== undefined && d.build !== null;
    if (!image && !build) {
      return invalid(`Service "${name}" needs an image or a build section.`, lineOf(["services", name]));
    }
    const interpolateList = (list: unknown) =>
      Array.isArray(list) ? list.map((x) => (typeof x === "string" ? interpolate(x, env) : x)) : list;
    services.push({
      name,
      image: image || null,
      build,
      containerName: str(d.container_name),
      command: Array.isArray(d.command)
        ? (d.command as unknown[]).map((x) => str(x) ?? "").join(" ").trim() || null
        : str(d.command),
      ports: parsePorts(interpolateList(d.ports)),
      volumes: parseVolumes(interpolateList(d.volumes)),
      environment: parseEnvironment(d.environment),
      dependsOn: parseDependsOn(d.depends_on),
    });
  }

  const names = new Set(services.map((s) => s.name));
  for (const s of services) {
    for (const dep of s.dependsOn) {
      if (!names.has(dep)) {
        return invalid(`Service "${s.name}" depends on "${dep}", which is not defined.`, lineOf(["services", s.name, "depends_on"]));
      }
    }
  }

  const topVolumes =
    root.volumes && typeof root.volumes === "object" && !Array.isArray(root.volumes)
      ? Object.keys(root.volumes as Record<string, unknown>)
      : [];
  for (const s of services) {
    for (const v of s.volumes) {
      if (v.type === "volume" && v.source && !topVolumes.includes(v.source)) {
        return invalid(
          `Service "${s.name}" uses volume "${v.source}", which is not declared under the top-level volumes: key.`,
          lineOf(["services", s.name, "volumes"]),
        );
      }
    }
  }
  const networks =
    root.networks && typeof root.networks === "object" && !Array.isArray(root.networks)
      ? Object.keys(root.networks as Record<string, unknown>)
      : [];

  return {
    ok: true,
    model: {
      name: typeof root.name === "string" ? root.name : null,
      services,
      volumes: topVolumes,
      networks,
    },
  };
}

/** Docker compose project-name rules: lowercase alnum, dashes, underscores; starts with alnum. */
export function normalizeComposeProjectName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 100);
  return cleaned || "stack";
}
