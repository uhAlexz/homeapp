import type { CatalogSource, TemplateDetail, TemplateSummary } from "@/lib/templates/catalog";
import type { TemplateEnvVar, TemplateMount } from "@/lib/templates/variables";

/** Client-side helpers shared by the templates catalog, detail page and setup wizard. */

export type { CatalogSource, TemplateDetail, TemplateSummary, TemplateEnvVar, TemplateMount };

export interface CatalogResponse {
  templates: TemplateSummary[];
  tags: string[];
  source: CatalogSource;
}

export interface TemplateResponse {
  template: TemplateDetail;
}

export type SortKey = "popular" | "name" | "updated";

export const SORTS: readonly [SortKey, string][] = [
  ["popular", "Popular"],
  ["name", "Name"],
  ["updated", "Recently updated"],
];

export function parseSort(value: string | null | undefined): SortKey {
  return value === "name" || value === "updated" ? value : "popular";
}

export function sortTemplates(list: readonly TemplateSummary[], sort: SortKey): TemplateSummary[] {
  const byName = (a: TemplateSummary, b: TemplateSummary) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const copy = [...list];
  if (sort === "name") return copy.sort(byName);
  if (sort === "updated") {
    const t = (x: TemplateSummary) => (x.lastActivity ? Date.parse(x.lastActivity) || 0 : 0);
    return copy.sort((a, b) => t(b) - t(a) || byName(a, b));
  }
  return copy.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1) || byName(a, b));
}

export function matchesQuery(t: TemplateSummary, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return [t.id, t.name, t.description, t.tagline ?? "", ...t.tags].some((s) => s.toLowerCase().includes(needle));
}

export function matchesTag(t: TemplateSummary, tag: string | null): boolean {
  if (!tag) return true;
  const key = tag.toLowerCase();
  return t.tags.some((x) => x.toLowerCase() === key);
}

/** Tags ordered by how many templates use them (ties alphabetical). */
export function popularTags(list: readonly TemplateSummary[], limit: number): string[] {
  const count = new Map<string, { label: string; n: number }>();
  for (const t of list) {
    for (const tag of t.tags) {
      const key = tag.toLowerCase();
      const cur = count.get(key);
      if (cur) cur.n++;
      else count.set(key, { label: tag, n: 1 });
    }
  }
  return [...count.values()]
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map((x) => x.label);
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat("en");

export function formatStars(n: number | null | undefined): string | null {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return compact.format(n);
}

export function formatStarsLong(n: number | null | undefined): string | null {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return `${full.format(n)} GitHub stars`;
}

export function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" }).format(t);
}

/** Display name: Dokploy ids are sometimes lowercase ("jellyfin"). */
export function displayName(t: Pick<TemplateSummary, "name">): string {
  const n = t.name.trim();
  return n && n === n.toLowerCase() ? n.charAt(0).toUpperCase() + n.slice(1) : n;
}

export function oneLiner(t: Pick<TemplateSummary, "tagline" | "description">): string {
  return t.tagline?.trim() || t.description.trim();
}

/** Carry `?project=<slug>` (adding to an existing project) across template links. */
export function withProject(href: string, projectSlug: string | null | undefined): string {
  if (!projectSlug) return href;
  const sep = href.includes("?") ? "&" : "?";
  return `${href}${sep}project=${encodeURIComponent(projectSlug)}`;
}

export function templateHref(id: string, projectSlug?: string | null): string {
  return withProject(`/templates/${encodeURIComponent(id)}`, projectSlug);
}

export function deployHref(id: string, projectSlug?: string | null): string {
  return withProject(`/templates/${encodeURIComponent(id)}/deploy`, projectSlug);
}

/** Safe external link (http/https only). */
export function externalUrl(u: string | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Stable, attribute-safe test id fragment. */
export function testIdPart(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]+/g, "-");
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

export function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** Names (and their slugs) already in use, compared case-insensitively. */
export function nameTaken(name: string, existing: readonly string[]): boolean {
  const lower = name.trim().toLowerCase();
  const slug = slugifyName(name);
  return existing.some((e) => e.trim().toLowerCase() === lower || (slug !== "" && slugifyName(e) === slug));
}

/** "Jellyfin" → "Jellyfin 2": the first name not in `existing` (by name or slug). */
export function suggestFreeName(name: string, existing: readonly string[]): string {
  const base = name.trim() || "App";
  if (!nameTaken(base, existing)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base} ${i}`;
    if (!nameTaken(candidate, existing)) return candidate;
  }
  return `${base} ${Date.now().toString(36).slice(-4)}`;
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function randomUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * A fresh random value shaped like `value` (uuid, hex, base64 or alphanumeric of the same
 * length). Returns null for values Home can't safely regenerate in the browser (signed JWTs,
 * ports, anything with other characters).
 */
export function regenerateLike(value: string): string | null {
  const v = value.trim();
  if (!v || v.length > 512) return null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return randomUuid();
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v)) return null; // signed JWT
  if (/^\d+$/.test(v)) return null; // ports, timestamps
  if (/^[0-9a-f]+$/.test(v) && v.length >= 6) {
    const bytes = randomBytes(Math.ceil(v.length / 2));
    return [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, v.length);
  }
  if (/^[A-Za-z0-9]+$/.test(v)) {
    const bytes = randomBytes(v.length);
    let out = "";
    for (let i = 0; i < v.length; i++) out += ALNUM[bytes[i] % ALNUM.length];
    return out;
  }
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(v) && v.length % 4 === 0) {
    const pad = v.endsWith("==") ? 2 : v.endsWith("=") ? 1 : 0;
    return toBase64(randomBytes((v.length / 4) * 3 - pad));
  }
  if (/^[A-Za-z0-9_-]+$/.test(v)) {
    // base64url-ish
    const bytes = randomBytes(v.length);
    const alphabet = `${ALNUM}-_`;
    let out = "";
    for (let i = 0; i < v.length; i++) out += alphabet[bytes[i] % alphabet.length];
    return out;
  }
  return null;
}

/** Minimum length for substring replacement of a regenerated secret (random, so no false hits). */
const MIN_SHARED_SECRET = 8;

/**
 * Replace a regenerated secret everywhere it was used (template variables are often shared:
 * DB_PASSWORD and POSTGRES_PASSWORD, or embedded in a DATABASE_URL). Returns the new lists and
 * how many *other* places changed.
 */
export function replaceSecretEverywhere<E extends { key: string; value: string }, M extends { content: string }>(
  env: readonly E[],
  mounts: readonly M[],
  key: string,
  oldValue: string,
  nextValue: string,
): { env: E[]; mounts: M[]; others: number } {
  let others = 0;
  const shared = oldValue.length >= MIN_SHARED_SECRET;
  const nextEnv = env.map((e) => {
    if (e.key === key) return { ...e, value: nextValue };
    if (shared && e.value.includes(oldValue)) {
      others++;
      return { ...e, value: e.value.split(oldValue).join(nextValue) };
    }
    return e;
  });
  const nextMounts = mounts.map((m) => {
    if (shared && m.content.includes(oldValue)) {
      others++;
      return { ...m, content: m.content.split(oldValue).join(nextValue) };
    }
    return m;
  });
  return { env: nextEnv, mounts: nextMounts, others };
}

export function maskValue(value: string): string {
  if (!value) return "";
  return "•".repeat(Math.min(Math.max(value.length, 8), 24));
}

// ---------------------------------------------------------------------------
// Line diff (review step)
// ---------------------------------------------------------------------------

export type DiffLine = { kind: "same" | "add" | "del"; text: string; line: number | null };

/** Minimal LCS line diff; falls back to "everything changed" for very large files. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\n$/, "").split("\n");
  const b = after.replace(/\n$/, "").split("\n");
  if (a.length * b.length > 4_000_000) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text, line: null })),
      ...b.map((text, i) => ({ kind: "add" as const, text, line: i + 1 })),
    ];
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: b[j], line: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i], line: null });
      i++;
    } else {
      out.push({ kind: "add", text: b[j], line: j + 1 });
      j++;
    }
  }
  while (i < n) out.push({ kind: "del", text: a[i++], line: null });
  while (j < m) {
    out.push({ kind: "add", text: b[j], line: j + 1 });
    j++;
  }
  return out;
}

/** Changed lines with `context` unchanged lines around them; gaps become `null`. */
export function diffHunks(lines: readonly DiffLine[], context = 2): (DiffLine | null)[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, idx) => {
    if (l.kind === "same") return;
    for (let k = Math.max(0, idx - context); k <= Math.min(lines.length - 1, idx + context); k++) keep[k] = true;
  });
  const out: (DiffLine | null)[] = [];
  let gap = false;
  lines.forEach((l, idx) => {
    if (keep[idx]) {
      out.push(l);
      gap = false;
    } else if (!gap) {
      out.push(null);
      gap = true;
    }
  });
  return out;
}
