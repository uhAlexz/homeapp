/**
 * Pure helpers for pasting .env text into the environment editor (client-safe: no node:fs).
 * `A=1\nB=2`, `export A=1`, quoted values and `# comments` are understood.
 */

export interface EnvPair {
  key: string;
  value: string;
}

// Mirrors validateEnvKey in src/lib/projects/env-file.ts.
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };

function unquote(raw: string): string {
  const q = raw[0];
  if (q === '"') {
    let out = "";
    for (let i = 1; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "\\" && i + 1 < raw.length) {
        const next = raw[i + 1];
        out += ESCAPES[next] ?? `\\${next}`;
        i++;
        continue;
      }
      if (ch === '"') return out;
      out += ch;
    }
    return out; // unterminated: keep what we have
  }
  if (q === "'" || q === "`") {
    const end = raw.indexOf(q, 1);
    return end === -1 ? raw.slice(1) : raw.slice(1, end);
  }
  // Unquoted: an inline comment starts at whitespace + #.
  return raw.replace(/\s+#.*$/, "").trim();
}

/**
 * Parse pasted text into key/value pairs. Lines without `=`, blank lines, comments and
 * invalid keys are skipped. Returns [] when nothing looks like an assignment.
 */
export function parseEnvText(text: string): EnvPair[] {
  const out: EnvPair[] = [];
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const exported = /^export\s+/.exec(line);
    if (exported) line = line.slice(exported[0].length);
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!ENV_KEY_RE.test(key)) continue;
    out.push({ key, value: unquote(line.slice(eq + 1).trim()) });
  }
  return out;
}

/** True when a paste into a key field should be split into rows instead of pasted as-is. */
export function looksLikeEnvPaste(text: string): boolean {
  return (text.includes("\n") || text.includes("=")) && parseEnvText(text).length > 0;
}

/**
 * Merge pasted pairs into the rows: existing keys get the new value, new keys are appended.
 * When the row pasted into is blank, the first new key fills it instead of adding a row.
 */
export function mergeEnvPairs<R extends EnvPair>(
  rows: readonly R[],
  index: number,
  pairs: readonly EnvPair[],
  make: (pair: EnvPair) => R,
): { rows: R[]; added: number; updated: number } {
  const next = rows.slice();
  let added = 0;
  let updated = 0;
  const target = next[index];
  let reuse = target && !target.key.trim() && !target.value ? index : -1;
  for (const pair of pairs) {
    const existing = next.findIndex((r) => r.key.trim() === pair.key);
    if (existing !== -1) {
      next[existing] = { ...next[existing], key: pair.key, value: pair.value };
      updated++;
    } else if (reuse !== -1) {
      next[reuse] = { ...next[reuse], key: pair.key, value: pair.value };
      reuse = -1;
      added++;
    } else {
      next.push(make(pair));
      added++;
    }
  }
  return { rows: next, added, updated };
}

const plural = (n: number) => (n === 1 ? "variable" : "variables");

/** "Added 2 variables and updated 1" / "Updated 1 variable". */
export function pasteSummary(added: number, updated: number): string {
  if (added && updated) return `Added ${added} ${plural(added)} and updated ${updated}`;
  if (added) return `Added ${added} ${plural(added)}`;
  return `Updated ${updated} ${plural(updated)}`;
}
