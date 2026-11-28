import { promises as fs } from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/db/client";
import { isDemoMode } from "@/lib/docker";
import { ServiceError } from "@/lib/errors";
import snapshotData from "./snapshot/snapshot.json";
import { resolveTemplate, type ResolveContext, type TemplateSetup } from "./variables";

/**
 * Template catalog: Dokploy templates index (MIT) enriched with the selfh.st
 * directory. Live data is cached for 24h in HOME_DATA_DIR/cache; the bundled
 * snapshot is used offline, in demo mode and in tests (never the network).
 */

export const DOKPLOY_META_URL = "https://templates.dokploy.com/meta.json";
export const DOKPLOY_BLUEPRINT_URL = (id: string, file: string) =>
  `https://raw.githubusercontent.com/Dokploy/templates/main/blueprints/${id}/${file}`;
export const SELFHST_SOFTWARE_URL = "https://cdn.jsdelivr.net/gh/selfhst/cdn@main/directory/software.json";
export const SELFHST_TAGS_URL = "https://cdn.jsdelivr.net/gh/selfhst/cdn@main/directory/tags.json";
export const SELFHST_ICON_URL = (slug: string) => `https://cdn.jsdelivr.net/gh/selfhst/icons/svg/${slug}.svg`;
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/;

export interface DokployMetaEntry {
  id: string;
  name: string;
  version?: string;
  description?: string;
  logo?: string;
  links?: { github?: string; website?: string; docs?: string };
  tags?: string[];
}

/** selfh.st positional row: [0]=id [1]=name [2]=slug [3]=website [4]=repo [5]=description [13]=stars [15]=last activity [17]=tag ids. */
export type SelfhstRow = unknown[];
/** selfh.st tag row: [0]=id [1]=name. */
export type SelfhstTag = unknown[];

export interface TemplateSummary {
  id: string;
  name: string;
  version: string | null;
  /** Dokploy description with its marketing sentence removed. */
  description: string;
  /** Short selfh.st one-liner when available. */
  tagline: string | null;
  tags: string[];
  /** selfh.st icon (SVG) when matched. */
  iconUrl: string | null;
  /** Dokploy blueprint logo. */
  logoUrl: string | null;
  links: { github?: string; website?: string; docs?: string };
  stars: number | null;
  lastActivity: string | null;
  selfhstSlug: string | null;
}

export interface TemplateDetail extends TemplateSummary {
  compose: string;
  templateToml: string;
  setup: TemplateSetup;
}

export type CatalogSource = "live" | "cache" | "snapshot";

export interface CatalogDeps {
  fetch?: typeof fetch;
  /** Default HOME_DATA_DIR/cache. */
  cacheDir?: string;
  /** Force the bundled snapshot. Default: demo mode or tests. */
  offline?: boolean;
  now?: () => number;
}

interface SnapshotShape {
  fetchedAt: string;
  meta: DokployMetaEntry[];
  blueprints: Record<string, { compose: string; template: string }>;
  selfhst: { software: SelfhstRow[]; tags: SelfhstTag[] };
}

const snapshot = snapshotData as unknown as SnapshotShape;

export function snapshotTemplateIds(): string[] {
  return snapshot.meta.map((m) => m.id);
}

function isOffline(deps: CatalogDeps): boolean {
  if (deps.offline !== undefined) return deps.offline;
  if (deps.fetch) return false;
  return isDemoMode() || process.env.HOME_TEMPLATES_OFFLINE === "true" || !!process.env.VITEST || process.env.NODE_ENV === "test";
}

function cacheDir(deps: CatalogDeps): string {
  return deps.cacheDir ?? path.join(dataDir(), "cache");
}

// ---------------------------------------------------------------------------
// Merge (pure)
// ---------------------------------------------------------------------------

const normRepo = (u: unknown) =>
  String(u ?? "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
const slugify = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

function cleanDescription(d: string | undefined): string {
  if (!d) return "";
  return d
    .replace(/\s*Self-host it on your own server with Dokploy[^.]*\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function httpUrl(u: unknown): string | undefined {
  if (typeof u !== "string" || !u.trim()) return undefined;
  const s = u.trim();
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

export function mergeCatalog(meta: DokployMetaEntry[], software: SelfhstRow[], tags: SelfhstTag[]): TemplateSummary[] {
  const tagName = new Map(tags.map((t) => [Number(t[0]), String(t[1])]));
  const bySlug = new Map<string, SelfhstRow>();
  const byRepo = new Map<string, SelfhstRow>();
  for (const r of software) {
    if (typeof r[2] === "string") bySlug.set(r[2], r);
    const repo = normRepo(r[4]);
    if (repo && !byRepo.has(repo)) byRepo.set(repo, r);
  }

  const out: TemplateSummary[] = [];
  for (const m of meta) {
    if (!m || typeof m.id !== "string" || !TEMPLATE_ID_RE.test(m.id)) continue;
    const repo = normRepo(m.links?.github);
    const row =
      (repo ? byRepo.get(repo) : undefined) ??
      bySlug.get(m.id) ??
      bySlug.get(m.id.replace(/-(sqlite|postgres|postgresql|mysql|mariadb|aio|ce)$/, "")) ??
      bySlug.get(slugify(m.name));
    const slug = row && typeof row[2] === "string" ? row[2] : null;
    const starsRaw = row ? Number.parseInt(String(row[13] ?? ""), 10) : NaN;
    const selfTags = row && Array.isArray(row[17]) ? (row[17] as unknown[]).map((id) => tagName.get(Number(id))).filter((x): x is string => !!x) : [];
    const tagSet = new Map<string, string>();
    for (const t of [...(m.tags ?? []), ...selfTags]) {
      const key = t.toLowerCase();
      if (!tagSet.has(key)) tagSet.set(key, t);
    }
    out.push({
      id: m.id,
      name: m.name || m.id,
      version: m.version ?? null,
      description: cleanDescription(m.description) || (row ? String(row[5] ?? "") : ""),
      tagline: row && typeof row[5] === "string" && row[5] ? row[5] : null,
      tags: [...tagSet.values()],
      iconUrl: slug ? SELFHST_ICON_URL(slug) : null,
      logoUrl: m.logo ? DOKPLOY_BLUEPRINT_URL(m.id, m.logo) : null,
      links: {
        ...(httpUrl(m.links?.github) ? { github: httpUrl(m.links?.github) } : {}),
        ...(httpUrl(m.links?.website) ?? httpUrl(row?.[3]) ? { website: httpUrl(m.links?.website) ?? httpUrl(row?.[3]) } : {}),
        ...(httpUrl(m.links?.docs) ? { docs: httpUrl(m.links?.docs) } : {}),
      },
      stars: Number.isFinite(starsRaw) ? starsRaw : null,
      lastActivity: row && typeof row[15] === "string" && row[15] ? row[15] : null,
      selfhstSlug: slug,
    });
  }
  return out.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Cache + fetch
// ---------------------------------------------------------------------------

async function readCache<T>(file: string, now: number): Promise<{ data: T; fresh: boolean } | null> {
  try {
    const raw = JSON.parse(await fs.readFile(file, "utf8")) as { fetchedAt: number; data: T };
    return { data: raw.data, fresh: now - raw.fetchedAt < CACHE_TTL_MS };
  } catch {
    return null;
  }
}

async function writeCache(file: string, data: unknown, now: number): Promise<void> {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ fetchedAt: now, data }), "utf8");
  } catch (err) {
    console.error("template cache write failed", err);
  }
}

async function fetchWithTimeout(f: typeof fetch, url: string, kind: "json" | "text"): Promise<unknown> {
  const res = await f(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { "user-agent": "Home (self-hosted)" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return kind === "json" ? res.json() : res.text();
}

/** Cached fetch: fresh cache → network → stale cache → null. */
async function cached<T>(
  deps: CatalogDeps,
  name: string,
  url: string,
  kind: "json" | "text",
  validate: (v: unknown) => v is T,
): Promise<{ data: T; source: "live" | "cache" } | null> {
  const now = deps.now?.() ?? Date.now();
  const file = path.join(cacheDir(deps), name);
  const hit = await readCache<T>(file, now);
  if (hit?.fresh) return { data: hit.data, source: "cache" };
  try {
    const data = await fetchWithTimeout(deps.fetch ?? fetch, url, kind);
    if (!validate(data)) throw new Error(`${url}: unexpected response`);
    await writeCache(file, data, now);
    return { data, source: "live" };
  } catch (err) {
    console.warn("template catalog fetch failed", err instanceof Error ? err.message : err);
    return hit ? { data: hit.data, source: "cache" } : null;
  }
}

const isArray = (v: unknown): v is unknown[] => Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";

export interface CatalogResult {
  templates: TemplateSummary[];
  source: CatalogSource;
  tags: string[];
}

export async function listTemplates(
  opts: { query?: string; tag?: string } = {},
  deps: CatalogDeps = {},
): Promise<CatalogResult> {
  let meta: DokployMetaEntry[] = snapshot.meta;
  let software: SelfhstRow[] = snapshot.selfhst.software;
  let tags: SelfhstTag[] = snapshot.selfhst.tags;
  let source: CatalogSource = "snapshot";

  if (!isOffline(deps)) {
    const m = await cached(deps, "templates-meta.json", DOKPLOY_META_URL, "json", isArray);
    if (m && m.data.length > 0) {
      meta = m.data as DokployMetaEntry[];
      source = m.source;
      const [s, t] = await Promise.all([
        cached(deps, "selfhst-software.json", SELFHST_SOFTWARE_URL, "json", isArray),
        cached(deps, "selfhst-tags.json", SELFHST_TAGS_URL, "json", isArray),
      ]);
      if (s) software = s.data as SelfhstRow[];
      if (t) tags = t.data as SelfhstTag[];
    }
  }

  let templates = mergeCatalog(meta, software, tags);
  const allTags = [...new Set(templates.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b));
  const q = opts.query?.trim().toLowerCase();
  if (q) {
    templates = templates.filter((t) =>
      [t.id, t.name, t.description, t.tagline ?? "", ...t.tags].some((s) => s.toLowerCase().includes(q)),
    );
  }
  if (opts.tag) {
    const tag = opts.tag.toLowerCase();
    templates = templates.filter((t) => t.tags.some((x) => x.toLowerCase() === tag));
  }
  return { templates, source, tags: allTags };
}

async function loadBlueprint(id: string, deps: CatalogDeps): Promise<{ compose: string; template: string } | null> {
  if (!isOffline(deps)) {
    const [compose, template] = await Promise.all([
      cached(deps, path.join("templates", id, "docker-compose.yml.json"), DOKPLOY_BLUEPRINT_URL(id, "docker-compose.yml"), "text", isString),
      cached(deps, path.join("templates", id, "template.toml.json"), DOKPLOY_BLUEPRINT_URL(id, "template.toml"), "text", isString),
    ]);
    if (compose && template) return { compose: compose.data, template: template.data };
  }
  return snapshot.blueprints[id] ?? null;
}

export async function getTemplate(
  id: string,
  opts: { resolve?: ResolveContext } = {},
  deps: CatalogDeps = {},
): Promise<TemplateDetail> {
  if (!TEMPLATE_ID_RE.test(id)) throw new ServiceError(400, "Invalid template id.", { code: "invalid_template_id" });
  const { templates, source } = await listTemplates({}, deps);
  const summary = templates.find((t) => t.id === id);
  if (!summary) {
    throw new ServiceError(404, "Template not found.", {
      code: "not_found",
      hint: source === "snapshot" ? "Only the bundled templates are available offline." : undefined,
    });
  }
  const bp = await loadBlueprint(id, deps);
  if (!bp) {
    throw new ServiceError(502, "Could not download this template's files.", {
      code: "template_unavailable",
      hint: "Check that Home can reach raw.githubusercontent.com, then try again.",
    });
  }
  let setup: TemplateSetup;
  try {
    setup = resolveTemplate({ id, compose: bp.compose, templateToml: bp.template }, opts.resolve);
  } catch (err) {
    throw new ServiceError(422, err instanceof Error ? err.message : "Template is invalid.", { code: "invalid_template" });
  }
  return { ...summary, compose: bp.compose, templateToml: bp.template, setup };
}
