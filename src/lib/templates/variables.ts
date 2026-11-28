import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { parse as parseToml } from "smol-toml";
import { parseCompose, type ComposePort, type ComposeVolumeMount } from "@/lib/compose/parse";

/**
 * Dokploy template.toml support: resolves `[variables]` helpers and produces
 * the setup schema the "install template" wizard edits before deploying.
 *
 * Helpers: ${domain} ${password[:n]} ${base64[:n]} ${hash[:n]} ${uuid}
 * ${randomPort} ${email} ${username} ${timestamp} ${timestamps}
 * ${jwt[:n]} / ${jwt:<secretVar>[:<payload json>]} (HS256, best effort).
 */

export interface TemplateEnvVar {
  key: string;
  value: string;
  /** Value came from a random helper (password, base64, hash, uuid, jwt…). */
  generated: boolean;
  /** Should be masked in the UI. */
  secret: boolean;
}

export interface TemplateDomain {
  service: string;
  port: number;
  host: string;
  path?: string;
}

export interface TemplateMount {
  /** Relative to the stack folder (always under `files/`). */
  filePath: string;
  content: string;
}

export interface TemplateService {
  name: string;
  image: string | null;
  ports: ComposePort[];
  volumes: ComposeVolumeMount[];
}

export interface TemplateSetup {
  env: TemplateEnvVar[];
  domains: TemplateDomain[];
  mounts: TemplateMount[];
  services: TemplateService[];
  /** Compose with Dokploy's `../files/` mount paths rewritten to `./files/`. */
  compose: string;
  warnings: string[];
}

export interface ResolveContext {
  /** Used for ${domain}. Default `<templateId>.localhost`. */
  domain?: string;
  email?: string;
  username?: string;
  now?: () => Date;
  /** Injectable randomness for deterministic tests. */
  random?: {
    bytes(n: number): Buffer;
    int(min: number, max: number): number;
    uuid(): string;
  };
}

const defaultRandom = {
  bytes: (n: number) => randomBytes(n),
  int: (min: number, max: number) => randomInt(min, max),
  uuid: () => randomUUID(),
};

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const SECRET_KEY_RE = /pass|secret|key|token|salt|jwt|private|credential|auth/i;
const RANDOM_HELPERS = new Set(["password", "base64", "hash", "uuid", "jwt"]);
const MAX_LEN = 512;

function clampLen(raw: string | undefined, fallback: number): number {
  const n = raw === undefined ? fallback : Number.parseInt(raw, 10);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_LEN) : fallback;
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

interface HelperResult {
  value: string;
  generated: boolean;
}

/** Evaluate one `${…}` expression. Returns null when it is not a helper. */
export function evaluateHelper(
  expr: string,
  ctx: ResolveContext & { templateId?: string },
  variables: Record<string, string> = {},
): HelperResult | null {
  const rnd = ctx.random ?? defaultRandom;
  const [name, ...params] = expr.split(":");
  switch (name) {
    case "domain":
      return { value: ctx.domain ?? `${ctx.templateId ?? "app"}.localhost`, generated: false };
    case "password": {
      const len = clampLen(params[0], 16);
      const bytes = rnd.bytes(len);
      let out = "";
      for (let i = 0; i < len; i++) out += ALNUM[bytes[i] % ALNUM.length];
      return { value: out, generated: true };
    }
    case "base64":
      return { value: rnd.bytes(clampLen(params[0], 32)).toString("base64"), generated: true };
    case "hash": {
      const len = clampLen(params[0], 8);
      return { value: rnd.bytes(Math.ceil(len / 2)).toString("hex").slice(0, len), generated: true };
    }
    case "uuid":
      return { value: rnd.uuid(), generated: true };
    case "randomPort":
      return { value: String(rnd.int(20000, 40000)), generated: true };
    case "email":
      return { value: ctx.email ?? "admin@example.com", generated: false };
    case "username":
      return { value: ctx.username ?? "admin", generated: false };
    case "timestamp":
    case "timestampms":
      return { value: String((ctx.now?.() ?? new Date()).getTime()), generated: false };
    case "timestamps":
      return { value: String(Math.floor((ctx.now?.() ?? new Date()).getTime() / 1000)), generated: false };
    case "jwt": {
      // ${jwt} / ${jwt:32} → random secret; ${jwt:secretVar[:payload]} → signed HS256 token.
      if (params.length === 0 || /^\d+$/.test(params[0])) {
        return { value: b64url(rnd.bytes(clampLen(params[0], 32))).slice(0, clampLen(params[0], 32)), generated: true };
      }
      const secret = variables[params[0]] ?? params[0];
      let payload: Record<string, unknown> = {};
      const rawPayload = params.slice(1).join(":");
      if (rawPayload) {
        try {
          const parsed = JSON.parse(rawPayload);
          if (parsed && typeof parsed === "object") payload = parsed as Record<string, unknown>;
        } catch {
          /* best effort: keep empty payload */
        }
      }
      const now = Math.floor((ctx.now?.() ?? new Date()).getTime() / 1000);
      payload = { iat: now, exp: now + 10 * 365 * 24 * 3600, ...payload };
      const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
      const body = b64url(JSON.stringify(payload));
      const sig = b64url(createHmac("sha256", secret).update(`${head}.${body}`).digest());
      return { value: `${head}.${body}.${sig}`, generated: true };
    }
    default:
      return null;
  }
}

const PLACEHOLDER_RE = /\$\{([^}]+)\}/g;

/** Replace `${var}` / `${helper}` in a string. Unknown placeholders stay untouched (compose may own them). */
function substitute(
  input: string,
  variables: Record<string, string>,
  ctx: ResolveContext & { templateId?: string },
  generatedVars: Set<string>,
): { value: string; generated: boolean } {
  let generated = false;
  const value = input.replace(PLACEHOLDER_RE, (match, expr: string) => {
    const key = expr.trim();
    if (Object.prototype.hasOwnProperty.call(variables, key)) {
      if (generatedVars.has(key)) generated = true;
      return variables[key];
    }
    const helper = evaluateHelper(key, ctx, variables);
    if (helper) {
      if (helper.generated) generated = true;
      return helper.value;
    }
    return match;
  });
  return { value, generated };
}

interface RawTemplate {
  variables?: Record<string, unknown>;
  config?: {
    env?: unknown;
    domains?: unknown;
    mounts?: unknown;
  };
}

export function parseTemplateToml(text: string): RawTemplate {
  try {
    return parseToml(text) as RawTemplate;
  } catch (err) {
    throw new Error(`template.toml is invalid: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  }
}

function envEntries(raw: unknown): [string, string][] {
  if (Array.isArray(raw)) {
    const out: [string, string][] = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const line = item.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      out.push([line.slice(0, eq).trim(), line.slice(eq + 1)]);
    }
    return out;
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, v === null || v === undefined ? "" : String(v)]);
  }
  return [];
}

function mountPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "");
  const safe = cleaned
    .split("/")
    .filter((p) => p && p !== "." && p !== "..")
    .join("/");
  return `files/${safe}`;
}

export function resolveTemplate(
  input: { id: string; compose: string; templateToml: string },
  ctx: ResolveContext = {},
): TemplateSetup {
  const raw = parseTemplateToml(input.templateToml);
  const c = { ...ctx, templateId: input.id };
  const warnings: string[] = [];

  // 1. Variables, in declaration order (later ones may reference earlier ones).
  const variables: Record<string, string> = {};
  const generatedVars = new Set<string>();
  for (const [key, value] of Object.entries(raw.variables ?? {})) {
    const res = substitute(String(value ?? ""), variables, c, generatedVars);
    variables[key] = res.value;
    if (res.generated) generatedVars.add(key);
  }

  // 2. Env.
  const env: TemplateEnvVar[] = [];
  const seen = new Set<string>();
  for (const [key, value] of envEntries(raw.config?.env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      warnings.push(`Skipped invalid environment variable name "${key}".`);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const res = substitute(value, variables, c, generatedVars);
    env.push({ key, value: res.value, generated: res.generated, secret: res.generated || SECRET_KEY_RE.test(key) });
  }

  // 3. Domains.
  const domains: TemplateDomain[] = [];
  if (Array.isArray(raw.config?.domains)) {
    for (const d of raw.config.domains as Record<string, unknown>[]) {
      const service = typeof d.serviceName === "string" ? d.serviceName : null;
      const port = typeof d.port === "number" ? d.port : Number.parseInt(String(d.port ?? ""), 10);
      if (!service || !Number.isInteger(port)) continue;
      const host = substitute(String(d.host ?? "${domain}"), variables, c, generatedVars).value;
      const pathValue = typeof d.path === "string" && d.path && d.path !== "/" ? d.path : undefined;
      domains.push({ service, port, host, ...(pathValue ? { path: pathValue } : {}) });
    }
  }

  // 4. Mounts → files/<path>; Dokploy keeps them in ../files relative to the compose file.
  const mounts: TemplateMount[] = [];
  if (Array.isArray(raw.config?.mounts)) {
    for (const m of raw.config.mounts as Record<string, unknown>[]) {
      if (typeof m.filePath !== "string" || typeof m.content !== "string") continue;
      mounts.push({
        filePath: mountPath(substitute(m.filePath, variables, c, generatedVars).value),
        content: substitute(m.content, variables, c, generatedVars).value,
      });
    }
  }
  const compose = input.compose.replace(/(^|[\s"'\-:])\.\.\/files\//g, "$1./files/");

  // 5. Services from the compose file, interpolated with the resolved env.
  let services: TemplateService[] = [];
  const parsed = parseCompose(compose, { env: Object.fromEntries(env.map((e) => [e.key, e.value])) });
  if (parsed.ok) {
    services = parsed.model.services.map((s) => ({ name: s.name, image: s.image, ports: s.ports, volumes: s.volumes }));
    const names = new Set(services.map((s) => s.name));
    for (const d of domains) {
      if (!names.has(d.service)) warnings.push(`Domain points at service "${d.service}", which is not in the compose file.`);
    }
  } else {
    warnings.push(`The template's compose file could not be parsed: ${parsed.error.message}`);
  }

  return { env, domains, mounts, services, compose, warnings };
}

export function isRandomHelper(expr: string): boolean {
  return RANDOM_HELPERS.has(expr.split(":")[0]);
}
