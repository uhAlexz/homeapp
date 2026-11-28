import { isMap, isScalar, isSeq, parseDocument, Scalar, type Document, type YAMLMap, type YAMLSeq } from "yaml";

/**
 * Read and edit the `ports:` of compose services with the `yaml` Document API,
 * so comments, quoting and key order survive. Pure and client-safe (no node
 * imports): used by the template wizard in the browser and by the domains
 * service on the server (host port domains). `@/components/templates/compose-ports`
 * re-exports this module.
 *
 * Port keys are `<port>/<protocol>` ("8080/tcp") because tcp and udp can share
 * a host port number (DNS publishes 53/tcp and 53/udp).
 */

export type PortProtocol = "tcp" | "udp";

export const MIN_PORT = 1;
export const MAX_PORT = 65535;

/** One `ports:` entry of a service. */
export interface ServicePortEntry {
  /** Container port (first port of a range). */
  target: number;
  protocol: PortProtocol;
  /** Host port when published (first port of a range). */
  published?: number;
  hostIp?: string;
  /** Port ranges ("8000-8010:8000-8010") are reported but never edited. */
  range: boolean;
}

export interface ServicePorts {
  name: string;
  /** `network_mode: host`: ports are already on the host and `ports:` is not allowed. */
  hostNetwork: boolean;
  ports: ServicePortEntry[];
  /** `expose:` container ports (not reachable from the host). */
  expose: number[];
}

/** A port the wizard asks the user about. */
export interface AccessPoint {
  /** Stable id: `<service>-<target>-<protocol>`. */
  id: string;
  service: string;
  target: number;
  protocol: PortProtocol;
  /** Host port the template already publishes, if any. */
  published?: number;
  /** From a template domain (an HTTP entry point). */
  http: boolean;
  /** The template's domain host for this port (Dokploy `config.domains`). */
  host?: string;
  /** Service runs with host networking: nothing to choose. */
  hostNetwork: boolean;
}

export interface PortBinding {
  service: string;
  /** Container port. */
  target: number;
  /** Default "tcp". */
  protocol?: PortProtocol;
  /** Host port to publish, or null to stop publishing this container port. */
  hostPort: number | null;
}

export class ComposePortsError extends Error {
  readonly hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = "ComposePortsError";
    this.hint = hint;
  }
}

export function portKey(port: number, protocol: PortProtocol = "tcp"): string {
  return `${port}/${protocol}`;
}

export function isValidPort(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= MIN_PORT && n <= MAX_PORT;
}

function toPort(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  return isValidPort(n) ? n : undefined;
}

// ---------------------------------------------------------------------------
// Entry parsing / formatting
// ---------------------------------------------------------------------------

interface ParsedShort extends ServicePortEntry {
  /** The entry spelled out its protocol ("80:80/tcp"): keep it when rewriting. */
  explicitProtocol: boolean;
}

/** Short syntax: "80", "8080:80", "8080:80/udp", "127.0.0.1:8080:80", "[::1]:8080:80", ranges. */
function parseShort(raw: string): ParsedShort | null {
  let s = raw.trim();
  let protocol: PortProtocol = "tcp";
  let explicitProtocol = false;
  const slash = s.lastIndexOf("/");
  if (slash !== -1) {
    protocol = s.slice(slash + 1).trim().toLowerCase() === "udp" ? "udp" : "tcp";
    explicitProtocol = true;
    s = s.slice(0, slash);
  }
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
  else if (parts.length === 3 && !hostIp) [hostIp, pub, tgt] = parts;
  else return null;
  const range = tgt.includes("-") || (pub ?? "").includes("-");
  const target = toPort(tgt.split("-")[0].trim());
  if (!target) return null;
  const published = pub ? toPort(pub.split("-")[0].trim()) : undefined;
  return {
    target,
    protocol,
    ...(published ? { published } : {}),
    ...(hostIp ? { hostIp } : {}),
    range,
    explicitProtocol,
  };
}

function parseEntryNode(node: unknown): ParsedShort | null {
  if (isScalar(node)) {
    const v = node.value;
    if (typeof v !== "string" && typeof v !== "number") return null;
    return parseShort(String(v));
  }
  if (isMap(node)) {
    const target = toPort(node.get("target"));
    if (!target) return null;
    const pubRaw = node.get("published");
    const published = toPort(typeof pubRaw === "string" ? pubRaw.split("-")[0] : pubRaw);
    const hostIp = node.get("host_ip");
    return {
      target,
      protocol: node.get("protocol") === "udp" ? "udp" : "tcp",
      ...(published ? { published } : {}),
      ...(typeof hostIp === "string" && hostIp ? { hostIp } : {}),
      range: typeof pubRaw === "string" && pubRaw.includes("-"),
      explicitProtocol: node.has("protocol"),
    };
  }
  return null;
}

function formatShort(hostIp: string | undefined, host: number, target: number, suffix: string): string {
  const ip = hostIp ? (hostIp.includes(":") ? `[${hostIp}]:` : `${hostIp}:`) : "";
  return `${ip}${host}:${target}${suffix}`;
}

function quoted(doc: Document, value: string): Scalar {
  const node = doc.createNode(value) as Scalar;
  node.type = Scalar.QUOTE_DOUBLE;
  return node;
}

// ---------------------------------------------------------------------------
// Document helpers
// ---------------------------------------------------------------------------

function parseDoc(compose: string): Document {
  const doc = parseDocument(compose);
  if (doc.errors.length > 0) {
    const first = doc.errors[0].message.split("\n")[0];
    throw new ComposePortsError(`The compose file isn't valid YAML: ${first}`, "Fix the compose file, then choose the ports again.");
  }
  return doc;
}

function servicesMap(doc: Document): YAMLMap {
  const services = doc.get("services", true);
  if (!isMap(services)) {
    throw new ComposePortsError("The compose file has no services.", "Add a services: section to the compose file.");
  }
  return services;
}

function serviceMap(doc: Document, name: string): YAMLMap {
  const svc = servicesMap(doc).get(name, true);
  if (!isMap(svc)) {
    throw new ComposePortsError(`Service "${name}" isn't in the compose file.`, "Pick a port of a service that exists.");
  }
  return svc;
}

function keyName(key: unknown): string | null {
  if (isScalar(key)) return String(key.value);
  return typeof key === "string" ? key : null;
}

function usesHostNetwork(svc: YAMLMap): boolean {
  return svc.get("network_mode") === "host";
}

/** Put a new `ports:` right after `expose:` (or `image:` / `build:`), else at the end. */
function insertPorts(doc: Document, svc: YAMLMap, seq: YAMLSeq): void {
  if (svc.has("ports")) {
    svc.set("ports", seq);
    return;
  }
  let idx = -1;
  for (const k of ["expose", "image", "build"]) {
    idx = svc.items.findIndex((p) => keyName(p.key) === k);
    if (idx !== -1) break;
  }
  const pair = doc.createPair("ports", seq);
  if (idx === -1) svc.items.push(pair);
  else svc.items.splice(idx + 1, 0, pair);
}

function validateBinding(b: PortBinding): void {
  if (!b.service) throw new ComposePortsError("A port binding is missing its service.");
  if (!isValidPort(b.target)) {
    throw new ComposePortsError(`Container port ${String(b.target)} isn't valid.`, "Use a whole number between 1 and 65535.");
  }
  if (b.hostPort !== null && !isValidPort(b.hostPort)) {
    throw new ComposePortsError(`Host port ${String(b.hostPort)} isn't valid.`, "Use a whole number between 1 and 65535.");
  }
}

/** Apply one binding. Returns true when the document changed. */
function applyOne(doc: Document, b: PortBinding): boolean {
  validateBinding(b);
  const svc = serviceMap(doc, b.service);
  const protocol = b.protocol ?? "tcp";

  if (usesHostNetwork(svc)) {
    if (b.hostPort === null) return false;
    throw new ComposePortsError(
      `Service "${b.service}" uses host networking, so its ports are already on the host.`,
      "Leave this port as it is, or remove network_mode: host from the compose file.",
    );
  }

  const node = svc.get("ports", true);
  const seq = isSeq(node) ? node : null;
  const matches: number[] = [];
  if (seq) {
    seq.items.forEach((item, i) => {
      const e = parseEntryNode(item);
      if (e && !e.range && e.target === b.target && e.protocol === protocol) matches.push(i);
    });
  }

  if (b.hostPort === null) {
    if (!seq || matches.length === 0) return false;
    for (const i of [...matches].reverse()) seq.items.splice(i, 1);
    if (seq.items.length === 0) svc.delete("ports");
    return true;
  }

  const host = b.hostPort;
  if (seq && matches.length > 0) {
    const [first, ...rest] = matches;
    let changed = false;
    // Duplicate entries for the same container port would publish it twice.
    for (const i of [...rest].reverse()) {
      seq.items.splice(i, 1);
      changed = true;
    }
    const item = seq.items[first];
    const e = parseEntryNode(item)!;
    if (isMap(item)) {
      if (e.published === host && !e.range) return changed;
      const current = item.get("published");
      item.set("published", typeof current === "string" ? String(host) : host);
      return true;
    }
    if (e.published === host) return changed;
    const suffix = e.explicitProtocol ? `/${e.protocol}` : "";
    const value = formatShort(e.hostIp, host, e.target, suffix);
    if (isScalar(item)) {
      item.value = value;
      if (item.type !== Scalar.QUOTE_SINGLE) item.type = Scalar.QUOTE_DOUBLE;
    } else {
      seq.items[first] = quoted(doc, value);
    }
    return true;
  }

  const entry = quoted(doc, formatShort(undefined, host, b.target, protocol === "udp" ? "/udp" : ""));
  if (seq) {
    seq.items.push(entry);
    return true;
  }
  const created = doc.createNode([]) as YAMLSeq;
  created.flow = false;
  created.items.push(entry);
  insertPorts(doc, svc, created);
  return true;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Publish / unpublish container ports. Existing entries for the same container
 * port and protocol are updated in place (host IP, quoting and comments kept);
 * new ones are appended as `"<host>:<target>[/udp]"`. Ranges are never touched.
 * Returns the input unchanged (byte for byte) when nothing needed to change.
 * Throws ComposePortsError for invalid YAML, unknown services, invalid ports or
 * host-networked services.
 */
export function applyPortBindings(compose: string, bindings: readonly PortBinding[]): string {
  if (bindings.length === 0) return compose;
  const doc = parseDoc(compose);
  let changed = false;
  for (const b of bindings) changed = applyOne(doc, b) || changed;
  return changed ? doc.toString({ lineWidth: 0 }) : compose;
}

/** Single-binding convenience wrapper around applyPortBindings. */
export function setPortBinding(compose: string, binding: PortBinding): string {
  return applyPortBindings(compose, [binding]);
}

/** Ports, expose and host networking per service (document order). */
export function readServicePorts(compose: string): ServicePorts[] {
  const doc = parseDoc(compose);
  const services = servicesMap(doc);
  const out: ServicePorts[] = [];
  for (const pair of services.items) {
    const name = keyName(pair.key);
    if (!name || !isMap(pair.value)) continue;
    const svc = pair.value;
    const portsNode = svc.get("ports", true);
    const ports: ServicePortEntry[] = [];
    if (isSeq(portsNode)) {
      for (const item of portsNode.items) {
        const e = parseEntryNode(item);
        if (!e) continue;
        ports.push({
          target: e.target,
          protocol: e.protocol,
          ...(e.published ? { published: e.published } : {}),
          ...(e.hostIp ? { hostIp: e.hostIp } : {}),
          range: e.range,
        });
      }
    }
    const exposeNode = svc.get("expose", true);
    const expose: number[] = [];
    if (isSeq(exposeNode)) {
      for (const item of exposeNode.items) {
        const n = isScalar(item) ? toPort(String(item.value).split("/")[0]) : undefined;
        if (n) expose.push(n);
      }
    }
    out.push({ name, hostNetwork: usesHostNetwork(svc), ports, expose });
  }
  return out;
}

/**
 * Ports to offer in the wizard: the template's domains first (HTTP entry points),
 * then every non-range `ports:` entry of the compose file. De-duplicated by
 * service + container port + protocol. Unknown domain services are skipped.
 */
export function listAccessPoints(
  compose: string,
  domains: readonly { service: string; port: number; host?: string }[] = [],
): AccessPoint[] {
  const services = readServicePorts(compose);
  const byName = new Map(services.map((s) => [s.name, s]));
  const out: AccessPoint[] = [];
  const seen = new Set<string>();
  const push = (p: Omit<AccessPoint, "id">) => {
    const id = `${p.service}-${p.target}-${p.protocol}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, ...p });
  };
  for (const d of domains) {
    const svc = byName.get(d.service);
    if (!svc || !isValidPort(d.port)) continue;
    const existing = svc.ports.find((p) => !p.range && p.target === d.port && p.protocol === "tcp");
    push({
      service: d.service,
      target: d.port,
      protocol: "tcp",
      ...(existing?.published ? { published: existing.published } : {}),
      http: true,
      ...(d.host ? { host: d.host } : {}),
      hostNetwork: svc.hostNetwork,
    });
  }
  for (const svc of services) {
    for (const p of svc.ports) {
      if (p.range) continue;
      push({
        service: svc.name,
        target: p.target,
        protocol: p.protocol,
        ...(p.published ? { published: p.published } : {}),
        http: false,
        hostNetwork: svc.hostNetwork,
      });
    }
  }
  return out;
}

/** Host ports in use by existing containers: port key → container name. */
export function usedHostPorts(
  groups: readonly { containers: readonly { name: string; ports?: readonly { publicPort?: number; type: PortProtocol }[] }[] }[],
): Map<string, string> {
  const used = new Map<string, string>();
  for (const g of groups) {
    for (const c of g.containers) {
      for (const p of c.ports ?? []) {
        if (p.publicPort && isValidPort(p.publicPort)) {
          const key = portKey(p.publicPort, p.type === "udp" ? "udp" : "tcp");
          if (!used.has(key)) used.set(key, c.name);
        }
      }
    }
  }
  return used;
}

/**
 * Where to start looking for a free host port: what the template publishes,
 * else the container port, except privileged HTTP ports (< 1024) which start
 * at 8080 (port 80 is usually taken by a proxy or needs root).
 */
export function preferredHostPort(point: Pick<AccessPoint, "target" | "published" | "http">): number {
  if (point.published) return point.published;
  if (point.http && point.target < 1024) return 8080;
  return point.target;
}

/** First free port at or above `preferred` (wrapping to 1024), or null when none is free. */
export function suggestHostPort(
  preferred: number,
  taken: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  protocol: PortProtocol = "tcp",
): number | null {
  const start = isValidPort(preferred) ? preferred : 8080;
  for (let p = start; p <= MAX_PORT; p++) if (!taken.has(portKey(p, protocol))) return p;
  for (let p = 1024; p < start; p++) if (!taken.has(portKey(p, protocol))) return p;
  return null;
}

/**
 * Validate a host port typed by the user. Returns an error message, or null when it's fine.
 * `used`: ports of existing containers (key → container name); `reserved`: ports already
 * picked for other services in this wizard.
 */
export function validateHostPort(
  raw: string,
  opts: {
    protocol?: PortProtocol;
    used?: ReadonlyMap<string, string>;
    reserved?: ReadonlySet<string>;
  } = {},
): string | null {
  const s = raw.trim();
  if (!s) return "Enter a host port.";
  if (!/^\d+$/.test(s)) return "Use a whole number between 1 and 65535.";
  const n = Number.parseInt(s, 10);
  if (!isValidPort(n)) return "Use a whole number between 1 and 65535.";
  const key = portKey(n, opts.protocol ?? "tcp");
  const owner = opts.used?.get(key);
  if (owner) return `Port ${n} is already used by ${owner}.`;
  if (opts.reserved?.has(key)) return `Port ${n} is already picked for another service.`;
  return null;
}
