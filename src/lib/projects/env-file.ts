import { promises as fs } from "node:fs";
import path from "node:path";

export interface EnvEntry {
  key: string;
  value: string;
}

interface ParsedLine {
  key: string;
  value: string;
  exported: boolean;
  comment: string;
}

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function validateEnvKey(key: string): boolean {
  return KEY_RE.test(key);
}

function unescapeDouble(s: string): string {
  return s.replace(/\\([nrt"\\])/g, (_, c: string) =>
    c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c,
  );
}

function parseLine(line: string): ParsedLine | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  let rest = trimmed;
  const exported = /^export\s+/.test(rest);
  if (exported) rest = rest.replace(/^export\s+/, "");
  const eq = rest.indexOf("=");
  if (eq <= 0) return null;
  const key = rest.slice(0, eq).trim();
  if (!validateEnvKey(key)) return null;
  const raw = rest.slice(eq + 1).trimStart();
  const quote = raw[0];
  if (quote === '"' || quote === "'") {
    let end = -1;
    for (let i = 1; i < raw.length; i++) {
      if (quote === '"' && raw[i] === "\\") {
        i++;
        continue;
      }
      if (raw[i] === quote) {
        end = i;
        break;
      }
    }
    if (end !== -1) {
      const inner = raw.slice(1, end);
      const tail = raw.slice(end + 1).trim();
      return {
        key,
        value: quote === '"' ? unescapeDouble(inner) : inner,
        exported,
        comment: tail.startsWith("#") ? tail : "",
      };
    }
  }
  const m = /\s#/.exec(raw);
  const value = (m ? raw.slice(0, m.index) : raw).trim();
  return { key, value, exported, comment: m ? raw.slice(m.index).trim() : "" };
}

export function parseEnv(text: string): EnvEntry[] {
  const out: EnvEntry[] = [];
  const index = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) {
    const p = parseLine(line);
    if (!p) continue;
    const at = index.get(p.key);
    if (at === undefined) {
      index.set(p.key, out.length);
      out.push({ key: p.key, value: p.value });
    } else out[at] = { key: p.key, value: p.value };
  }
  return out;
}

export function serializeEnvValue(value: string): string {
  if (value === "") return "";
  if (!/[\s#"'=\\]/.test(value)) return value;
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

export function updateEnvText(original: string, vars: EnvEntry[]): string {
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const wanted = new Map<string, string>();
  for (const v of vars) {
    if (!validateEnvKey(v.key)) throw new Error(`Invalid environment variable name: ${v.key}`);
    wanted.set(v.key, v.value);
  }
  const lines = original === "" ? [] : original.split(/\r?\n/);
  let trailing = lines.length === 0 || lines[lines.length - 1] === "";
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const written = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const p = parseLine(line);
    if (!p) {
      out.push(line);
      continue;
    }
    if (!wanted.has(p.key) || written.has(p.key)) continue;
    written.add(p.key);
    const value = wanted.get(p.key)!;
    if (value === p.value) {
      out.push(line);
      continue;
    }
    const indent = /^\s*/.exec(line)?.[0] ?? "";
    out.push(
      `${indent}${p.exported ? "export " : ""}${p.key}=${serializeEnvValue(value)}${p.comment ? ` ${p.comment}` : ""}`,
    );
  }
  for (const [key, value] of wanted) {
    if (written.has(key)) continue;
    out.push(`${key}=${serializeEnvValue(value)}`);
    trailing = true;
  }
  if (out.length === 0) return "";
  return out.join(eol) + (trailing ? eol : "");
}

export function envPathFor(composePath: string): string {
  return path.join(path.dirname(composePath), ".env");
}

export async function readEnvFile(composePath: string): Promise<EnvEntry[]> {
  try {
    return parseEnv(await fs.readFile(envPathFor(composePath), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

export async function writeEnvFile(composePath: string, vars: EnvEntry[]): Promise<void> {
  const file = envPathFor(composePath);
  let original = "";
  try {
    original = await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const next = updateEnvText(original, vars);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, next, "utf8");
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}
