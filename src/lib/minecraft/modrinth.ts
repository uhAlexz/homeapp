import { createHash } from "node:crypto";
import { isDemoMode } from "@/lib/docker";
import { ServiceError } from "@/lib/errors";
import type { MinecraftServerType } from "@/lib/adapters/minecraft";

/**
 * Minimal Modrinth client for the Minecraft module's Mods tab.
 *
 * - `searchModrinth` wraps `GET /v2/search` with facets derived from the server
 *   type (bukkit-family servers search plugins, fabric/forge search mods).
 * - `fetchModFile` resolves the newest compatible version via
 *   `GET /v2/project/<id>/version?loaders=[…]&game_versions=[…]`, downloads the
 *   primary file and verifies its sha512.
 * - Client-side-only projects (`server_side: "unsupported"`) are filtered out
 *   of search and refused on install — they can't run on a server.
 *
 * `deps.fetch` is injectable for tests; demo mode returns fixture results and
 * never hits the network.
 */

export const MODRINTH_API = "https://api.modrinth.com/v2";

/** A mod/plugin file can't be bigger than this to be installed. */
export const MAX_MOD_FILE_BYTES = 200 * 1024 * 1024;

export type ModKind = "mod" | "plugin";

export interface ModrinthDeps {
  fetch?: typeof fetch;
  /** Force fixture results regardless of HOME_DEMO_MODE. */
  demo?: boolean;
  timeoutMs?: number;
}

export interface ModHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  iconUrl: string | null;
  categories: string[];
  clientSide?: string;
  serverSide?: string;
}

export interface ModSearchResult {
  hits: ModHit[];
  total: number;
  offset: number;
  limit: number;
  kind: ModKind;
}

export interface ResolvedModFile {
  projectId: string;
  slug: string;
  title: string;
  versionId: string;
  versionName: string;
  fileName: string;
  bytes: number;
  data: Buffer;
}

// ---------------------------------------------------------------------------
// Server type → Modrinth facets
// ---------------------------------------------------------------------------

/** Loader names queried for a server type. Vanilla/bedrock return null — they can't run mods. */
export function loadersForServerType(type: MinecraftServerType): { kind: ModKind; loaders: string[] } | null {
  switch (type) {
    case "paper":
    case "purpur":
      return { kind: "plugin", loaders: [type, "paper", "bukkit", "spigot", "purpur"] };
    case "fabric":
      return { kind: "mod", loaders: ["fabric", "quilt"] };
    case "forge":
      return { kind: "mod", loaders: ["forge", "neoforge"] };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Fetch plumbing
// ---------------------------------------------------------------------------

function fetcher(deps: ModrinthDeps): typeof fetch {
  return deps.fetch ?? fetch;
}

async function getJson(deps: ModrinthDeps, url: string, what: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetcher(deps)(url, {
      headers: { accept: "application/json", "user-agent": "Home-minecraft-module" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
    });
  } catch (err) {
    throw new ServiceError(502, `Couldn't reach Modrinth: ${err instanceof Error ? err.message : String(err)}`, {
      code: "modrinth_unreachable",
      hint: "Check the server's internet connection and try again.",
    });
  }
  if (res.status === 404) {
    throw new ServiceError(404, `Modrinth couldn't find that ${what}.`, { code: "modrinth_not_found" });
  }
  if (!res.ok) {
    throw new ServiceError(502, `Modrinth answered ${res.status} for the ${what}.`, {
      code: "modrinth_error",
      hint: "Try again in a moment.",
    });
  }
  const data = await res.json().catch(() => null);
  if (data === null) {
    throw new ServiceError(502, `Modrinth answered ${res.status} with no JSON for the ${what}.`, { code: "modrinth_error" });
  }
  return data;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

interface RawSearchHit {
  project_id?: string;
  slug?: string;
  title?: string;
  description?: string;
  author?: string;
  downloads?: number;
  icon_url?: string;
  categories?: string[];
  client_side?: string;
  server_side?: string;
}

/** The /v2/search URL for a query — facets encode kind + loaders (+ game version when pinned). */
export function modrinthSearchUrl(input: {
  query: string;
  kind: ModKind;
  loaders?: string[];
  gameVersion?: string;
  limit?: number;
  offset?: number;
}): string {
  // Plugins live under TWO project types on Modrinth: "plugin" (newer uploads)
  // and "mod" (the original bucket — WorldEdit, LuckPerms & co. publish their
  // Bukkit/Paper jars there). The loader categories do the real filtering.
  const facets: string[][] = [
    input.kind === "plugin" ? ["project_type:plugin", "project_type:mod"] : [`project_type:${input.kind}`],
  ];
  if (input.loaders && input.loaders.length > 0) {
    facets.push(input.loaders.map((l) => `categories:${l}`));
  }
  if (input.gameVersion) facets.push([`versions:${input.gameVersion}`]);
  const params = new URLSearchParams();
  params.set("query", input.query);
  params.set("limit", String(Math.min(Math.max(input.limit ?? 20, 1), 100)));
  params.set("offset", String(Math.max(input.offset ?? 0, 0)));
  params.set("facets", JSON.stringify(facets));
  return `${MODRINTH_API}/search?${params.toString()}`;
}

export async function searchModrinth(
  input: { query: string; kind: ModKind; loaders?: string[]; gameVersion?: string; limit?: number; offset?: number },
  deps: ModrinthDeps = {},
): Promise<ModSearchResult> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const offset = Math.max(input.offset ?? 0, 0);
  if (deps.demo === true || (deps.demo !== false && isDemoMode())) {
    return {
      hits: demoSearchHits(input.query, input.kind),
      total: demoSearchHits(input.query, input.kind).length,
      offset,
      limit,
      kind: input.kind,
    };
  }
  const data = (await getJson(deps, modrinthSearchUrl({ ...input, limit, offset }), "search")) as {
    hits?: RawSearchHit[];
    total_hits?: number;
    offset?: number;
    limit?: number;
  };
  const hits = (Array.isArray(data.hits) ? data.hits : [])
    .map((h): ModHit => ({
      projectId: h.project_id ?? "",
      slug: h.slug ?? "",
      title: h.title ?? h.slug ?? h.project_id ?? "Unnamed",
      description: h.description ?? "",
      author: h.author ?? "",
      downloads: typeof h.downloads === "number" ? h.downloads : 0,
      iconUrl: typeof h.icon_url === "string" ? h.icon_url : null,
      categories: Array.isArray(h.categories) ? h.categories.filter((c): c is string => typeof c === "string") : [],
      clientSide: h.client_side,
      serverSide: h.server_side,
    }))
    .filter((h) => h.projectId && h.serverSide !== "unsupported");
  return {
    hits,
    total: typeof data.total_hits === "number" ? data.total_hits : hits.length,
    offset: typeof data.offset === "number" ? data.offset : offset,
    limit,
    kind: input.kind,
  };
}

// ---------------------------------------------------------------------------
// Install — resolve version + download file
// ---------------------------------------------------------------------------

interface RawVersion {
  id?: string;
  name?: string;
  version_number?: string;
  version_type?: string;
  game_versions?: string[];
  loaders?: string[];
  date_published?: string;
  downloads?: number;
  files?: {
    url?: string;
    filename?: string;
    primary?: boolean;
    size?: number;
    hashes?: { sha512?: string; sha1?: string };
  }[];
}

let latestReleaseCache: { at: number; version: string | null } | null = null;

/**
 * The newest released Minecraft version per Modrinth's tag feed — what
 * "latest" means when a server doesn't pin VERSION (cached 30 min; a
 * failed fetch caches null briefly rather than hammering the API).
 */
export async function latestGameVersion(deps: ModrinthDeps = {}): Promise<string | null> {
  if (deps.demo === true || (deps.demo !== false && isDemoMode())) return "1.21.1";
  if (latestReleaseCache && Date.now() - latestReleaseCache.at < 30 * 60_000) return latestReleaseCache.version;
  const data = (await getJson(deps, `${MODRINTH_API}/tag/game_version`, "game version list").catch(() => null)) as
    | { version?: string; version_type?: string }[]
    | null;
  const release =
    (Array.isArray(data) ? data : []).find((v) => v.version_type === "release" && typeof v.version === "string")
      ?.version ?? null;
  latestReleaseCache = { at: Date.now(), version: release };
  return release;
}

/** `GET /v2/project/<id>/version?loaders=[…]&game_versions=[…]` — newest first. */
export function modrinthVersionsUrl(projectId: string, loaders: string[], gameVersion?: string): string {
  const params = new URLSearchParams();
  if (loaders.length > 0) params.set("loaders", JSON.stringify(loaders));
  if (gameVersion) params.set("game_versions", JSON.stringify([gameVersion]));
  return `${MODRINTH_API}/project/${encodeURIComponent(projectId)}/version?${params.toString()}`;
}

/** One row of the version picker — enough to pick + label a specific build. */
export interface ModVersionSummary {
  id: string;
  /** `version_number` — "2.11.0-beta.2", the value users recognise. */
  versionNumber: string;
  /** Display name — usually "<version> for <game version>". */
  name: string;
  versionType: string;
  gameVersions: string[];
  loaders: string[];
  datePublished: string;
  downloads: number;
  /** Primary file size in bytes (0 when unknown). */
  fileSize: number;
}

/**
 * Fetch + validate a project and its compatible version list (loader + game
 * version filtered, newest first, versions without files dropped).
 */
async function projectWithVersions(
  projectId: string,
  input: { kind: ModKind; loaders: string[]; gameVersion?: string },
  deps: ModrinthDeps,
): Promise<{ id: string; slug: string; title: string; list: RawVersion[] }> {
  const project = (await getJson(deps, `${MODRINTH_API}/project/${encodeURIComponent(projectId)}`, "project")) as {
    id?: string;
    slug?: string;
    title?: string;
    project_type?: string;
    server_side?: string;
  };
  if (project.server_side === "unsupported") {
    throw new ServiceError(400, `${project.title ?? projectId} is a client-side ${input.kind} — it can't run on a server.`, {
      code: "client_only",
      hint: "Pick a project that supports servers.",
    });
  }
  // The loader-filtered version query is the real compatibility check — the
  // project_type gate only rules out types that can never run on a server
  // (packs, resource/shader packs) and plugin-typed projects for mod loaders.
  // A "mod" project CAN carry bukkit/paper builds, so plugins allow it.
  const NON_RUNNABLE = new Set(["modpack", "resourcepack", "datapack", "shader"]);
  const wrongKind =
    (project.project_type && NON_RUNNABLE.has(project.project_type)) ||
    (input.kind === "mod" && project.project_type === "plugin");
  if (wrongKind) {
    throw new ServiceError(
      400,
      `${project.title ?? projectId} is a ${project.project_type} — it can't run on this server.`,
      { code: "kind_mismatch", hint: `This server installs ${input.kind}s.` },
    );
  }

  const versions = (await getJson(
    deps,
    modrinthVersionsUrl(projectId, input.loaders, input.gameVersion),
    "version list",
  )) as RawVersion[];
  const list = (Array.isArray(versions) ? versions : [])
    .filter((v) => Array.isArray(v.files) && v.files.length > 0)
    .sort((a, b) => (b.date_published ?? "").localeCompare(a.date_published ?? ""));
  return { id: project.id ?? projectId, slug: project.slug ?? projectId, title: project.title ?? projectId, list };
}

/** The project's compatible versions for the picker — newest first. */
export async function listModVersions(
  projectId: string,
  input: { kind: ModKind; loaders: string[]; gameVersion?: string },
  deps: ModrinthDeps = {},
): Promise<ModVersionSummary[]> {
  if (deps.demo === true || (deps.demo !== false && isDemoMode())) {
    return [
      {
        id: "demo-version",
        versionNumber: "1.0.0",
        name: "1.0.0 (demo)",
        versionType: "release",
        gameVersions: input.gameVersion ? [input.gameVersion] : ["1.21.1"],
        loaders: input.loaders,
        datePublished: "2024-01-01T00:00:00Z",
        downloads: 1000,
        fileSize: 1024,
      },
    ];
  }
  const { list } = await projectWithVersions(projectId, input, deps);
  return list.map((v) => {
    const primary = v.files!.find((f) => f.primary === true) ?? v.files![0];
    return {
      id: String(v.id ?? ""),
      versionNumber: String(v.version_number ?? v.name ?? v.id ?? ""),
      name: String(v.name ?? v.version_number ?? v.id ?? ""),
      versionType: String(v.version_type ?? "release"),
      gameVersions: Array.isArray(v.game_versions) ? v.game_versions.filter((x): x is string => typeof x === "string") : [],
      loaders: Array.isArray(v.loaders) ? v.loaders.filter((x): x is string => typeof x === "string") : [],
      datePublished: String(v.date_published ?? ""),
      downloads: typeof v.downloads === "number" ? v.downloads : 0,
      fileSize: typeof primary?.size === "number" ? primary.size : 0,
    };
  });
}

/**
 * Resolve + download a compatible file for a project — the newest matching
 * version, or `input.versionId` to pin a specific one.
 * Throws 400 when the project is client-side only or the wrong kind, 404 when
 * no version matches the loader/game-version filters.
 */
export async function fetchModFile(
  projectId: string,
  input: { kind: ModKind; loaders: string[]; gameVersion?: string; versionId?: string },
  deps: ModrinthDeps = {},
): Promise<ResolvedModFile> {
  if (deps.demo === true || (deps.demo !== false && isDemoMode())) {
    return demoModFile(projectId, input.kind);
  }

  const { id: pid, slug, title, list } = await projectWithVersions(projectId, input, deps);
  const version = input.versionId ? list.find((v) => v.id === input.versionId) : list[0];
  if (!version) {
    throw new ServiceError(
      404,
      input.versionId ? `That ${title} version doesn't match this server.` : `No ${title} version matches this server.`,
      {
        code: "no_compatible_version",
        hint: input.versionId
          ? `It isn't published for Minecraft ${input.gameVersion ?? "this version"} on ${input.loaders.join(" / ")}.`
          : input.gameVersion
            ? `It has no release for Minecraft ${input.gameVersion} on ${input.loaders.join(" / ")}.`
            : `It has no release for ${input.loaders.join(" / ")}.`,
      },
    );
  }
  const file =
    version.files!.find((f) => f.primary === true && typeof f.url === "string" && typeof f.filename === "string") ??
    version.files!.find((f) => typeof f.url === "string" && typeof f.filename === "string");
  if (!file) {
    throw new ServiceError(404, `${title} has no downloadable file for this server.`, {
      code: "no_compatible_version",
    });
  }
  if (typeof file.size === "number" && file.size > MAX_MOD_FILE_BYTES) {
    throw new ServiceError(400, `${file.filename} is too large to install (${Math.round(file.size / 1e6)} MB).`, {
      code: "file_too_large",
    });
  }

  let res: Response;
  try {
    res = await fetcher(deps)(file.url!, { signal: AbortSignal.timeout(deps.timeoutMs ?? 60_000) });
  } catch (err) {
    throw new ServiceError(502, `Couldn't download ${file.filename}: ${err instanceof Error ? err.message : String(err)}`, {
      code: "modrinth_unreachable",
    });
  }
  if (!res.ok) {
    throw new ServiceError(502, `Modrinth answered ${res.status} for the ${file.filename} download.`, {
      code: "modrinth_error",
    });
  }
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_MOD_FILE_BYTES) {
    throw new ServiceError(400, `${file.filename} is too large to install.`, { code: "file_too_large" });
  }
  if (file.hashes?.sha512 && createHash("sha512").update(data).digest("hex") !== file.hashes.sha512) {
    throw new ServiceError(502, `${file.filename} failed its checksum — the download looks corrupt.`, {
      code: "checksum_failed",
      hint: "Try installing again.",
    });
  }

  return {
    projectId: pid,
    slug,
    title,
    versionId: version.id ?? "",
    versionName: version.version_number ?? version.name ?? "",
    fileName: file.filename!,
    bytes: data.length,
    data,
  };
}

// ---------------------------------------------------------------------------
// Demo fixtures
// ---------------------------------------------------------------------------

const DEMO_MODS: ModHit[] = [
  {
    projectId: "demo-sodium",
    slug: "sodium",
    title: "Sodium",
    description: "Modern rendering engine — hugely better frame rates.",
    author: "jellysquid3",
    downloads: 34_000_000,
    iconUrl: null,
    categories: ["fabric", "optimization"],
    clientSide: "required",
    serverSide: "unsupported",
  },
  {
    projectId: "demo-fabric-api",
    slug: "fabric-api",
    title: "Fabric API",
    description: "Core hooks every Fabric mod needs.",
    author: "modmuss50",
    downloads: 41_000_000,
    iconUrl: null,
    categories: ["fabric", "library"],
    clientSide: "required",
    serverSide: "required",
  },
  {
    projectId: "demo-lithium",
    slug: "lithium",
    title: "Lithium",
    description: "Server-side performance without changing gameplay.",
    author: "jellysquid3",
    downloads: 9_800_000,
    iconUrl: null,
    categories: ["fabric", "optimization"],
    clientSide: "optional",
    serverSide: "optional",
  },
  {
    projectId: "demo-terra",
    slug: "terra",
    title: "Terra",
    description: "Data-driven world generation for Fabric and Forge.",
    author: "dfsek",
    downloads: 800_000,
    iconUrl: null,
    categories: ["fabric", "forge", "worldgen"],
    clientSide: "optional",
    serverSide: "optional",
  },
];

const DEMO_PLUGINS: ModHit[] = [
  {
    projectId: "demo-viaversion",
    slug: "viaversion",
    title: "ViaVersion",
    description: "Lets newer Minecraft clients join your server.",
    author: "viaversion",
    downloads: 12_000_000,
    iconUrl: null,
    categories: ["bukkit", "spigot", "paper"],
    clientSide: "unsupported",
    serverSide: "required",
  },
  {
    projectId: "demo-luckperms",
    slug: "luckperms",
    title: "LuckPerms",
    description: "Permissions, groups and prefixes.",
    author: "lucko",
    downloads: 8_500_000,
    iconUrl: null,
    categories: ["bukkit", "spigot", "paper"],
    clientSide: "optional",
    serverSide: "required",
  },
  {
    projectId: "demo-discordsrv",
    slug: "discordsrv",
    title: "DiscordSRV",
    description: "Bridge server chat with a Discord channel.",
    author: "scarsz",
    downloads: 3_200_000,
    iconUrl: null,
    categories: ["bukkit", "spigot", "paper"],
    clientSide: "optional",
    serverSide: "required",
  },
];

function demoSearchHits(query: string, kind: ModKind): ModHit[] {
  const pool = kind === "plugin" ? DEMO_PLUGINS : DEMO_MODS;
  const q = query.trim().toLowerCase();
  return pool
    .filter((h) => h.serverSide !== "unsupported")
    .filter((h) => !q || h.title.toLowerCase().includes(q) || h.description.toLowerCase().includes(q) || h.slug.includes(q));
}

function demoModFile(projectId: string, kind: ModKind): ResolvedModFile {
  const hit = [...DEMO_MODS, ...DEMO_PLUGINS].find((h) => h.projectId === projectId || h.slug === projectId);
  if (!hit) {
    throw new ServiceError(404, `Modrinth couldn't find that project.`, { code: "modrinth_not_found" });
  }
  if (hit.serverSide === "unsupported") {
    throw new ServiceError(400, `${hit.title} is a client-side ${kind} — it can't run on a server.`, {
      code: "client_only",
    });
  }
  const fileName = `${hit.slug}-demo-1.0.0.jar`;
  const data = Buffer.from(`demo jar for ${hit.title} — generated by Home demo mode\n`, "utf8");
  return {
    projectId: hit.projectId,
    slug: hit.slug,
    title: hit.title,
    versionId: `${hit.projectId}-v1`,
    versionName: "1.0.0",
    fileName,
    bytes: data.length,
    data,
  };
}
