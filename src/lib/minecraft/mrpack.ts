import { inflateRawSync } from "node:zlib";
import { ServiceError } from "@/lib/errors";
import type { MinecraftServerType } from "@/lib/adapters/minecraft";

/**
 * Modpack import support.
 *
 * `.mrpack` files are plain zips: `modrinth.index.json` lists the files to
 * download (each with `env` side markers — `server: "unsupported"` or
 * `server: "optional"` + `client: "required"` means client-side only and is
 * skipped) plus `overrides/` (and `client-overrides/`, always skipped).
 *
 * Prism/MultiMC exports are also zips: `mmc-pack.json` (component list —
 * Minecraft version + loader), `instance.cfg` (instance name) and a
 * `minecraft/` dir of loose files. They don't carry per-file side markers, so
 * a preview suggests creating a new server with the mapped type/version.
 *
 * The zip reader is intentionally tiny: central directory + local headers,
 * `stored` and `deflate` only — enough for pack files and jar downloads.
 */

// ---------------------------------------------------------------------------
// Zip reader
// ---------------------------------------------------------------------------

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_SCAN = 66_000; // 64 KiB comment + 22-byte record
const MAX_ENTRIES = 20_000;
const MAX_UNCOMPRESSED = 512 * 1024 * 1024;

export interface ZipEntry {
  /** Entry name normalized to forward slashes. */
  name: string;
  dir: boolean;
  /** 0 = stored, 8 = deflated. */
  method: number;
  size: number;
  compressedSize: number;
  /** Absolute offset of the entry's file data in the buffer. */
  dataOffset: number;
}

function badZip(message: string): ServiceError {
  return new ServiceError(400, message, { code: "bad_pack" });
}

/** Read the central directory of a zip buffer. Throws ServiceError(400) on garbage. */
export function readZipEntries(buf: Buffer): ZipEntry[] {
  if (buf.length < 22) throw badZip("That file is too small to be a zip archive.");
  // End of central directory: search backwards from the tail for its signature.
  const window_ = Math.min(buf.length, EOCD_SCAN);
  let eocd = -1;
  for (let i = buf.length - 22; i >= buf.length - window_; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw badZip("Couldn't find the zip directory — is this a zip file?");

  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES || offset >= buf.length) {
    throw badZip("The zip directory looks corrupt.");
  }

  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== CENTRAL_SIG) {
      throw badZip("The zip directory looks corrupt.");
    }
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const size = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const rawName = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const name = rawName.replace(/\\/g, "/");
    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/") || name === "") {
      if (name !== "") entries.push({ name: name.slice(0, -1), dir: true, method, size: 0, compressedSize: 0, dataOffset: 0 });
      continue;
    }
    // The local header repeats name+extra lengths — data starts right after.
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL_SIG) {
      throw badZip("The zip directory looks corrupt.");
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + lNameLen + lExtraLen;
    if (dataOffset + compressedSize > buf.length) throw badZip("The zip directory looks corrupt.");
    entries.push({ name, dir: false, method, size, compressedSize, dataOffset });
  }
  return entries;
}

/** Extract one file entry. */
export function extractZipEntry(buf: Buffer, entry: ZipEntry): Buffer {
  if (entry.dir) return Buffer.alloc(0);
  if (entry.size > MAX_UNCOMPRESSED) {
    throw new ServiceError(400, `${entry.name} is too large to unpack.`, { code: "bad_pack" });
  }
  const raw = buf.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) {
    try {
      return inflateRawSync(raw);
    } catch {
      throw new ServiceError(400, `Couldn't decompress ${entry.name} — the archive is corrupt.`, {
        code: "bad_pack",
      });
    }
  }
  throw new ServiceError(400, `${entry.name} uses an unsupported compression method (${entry.method}).`, {
    code: "bad_pack",
  });
}

// ---------------------------------------------------------------------------
// Pack path hygiene — pack paths map into the server data dir
// ---------------------------------------------------------------------------

/** Sanitize a pack-relative path ("mods/x.jar") or null when unsafe. */
export function safePackPath(raw: string): string | null {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+/g, "/").replace(/\/$/, "");
  if (!cleaned || cleaned.length > 400) return null;
  if (/^[A-Za-z]:/.test(cleaned)) return null;
  const parts = cleaned.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return parts.join("/");
}

// ---------------------------------------------------------------------------
// modrinth.index.json
// ---------------------------------------------------------------------------

export interface MrpackIndexFile {
  path: string;
  sha512?: string;
  sha1?: string;
  bytes?: number;
  downloads: string[];
  client?: string;
  server?: string;
}

export interface MrpackIndex {
  name: string;
  versionId?: string;
  summary?: string;
  files: MrpackIndexFile[];
  dependencies: Record<string, string>;
}

function envSide(file: Record<string, unknown>, side: "client" | "server"): string | undefined {
  const env = file.env;
  if (env && typeof env === "object") {
    const v = (env as Record<string, unknown>)[side];
    if (typeof v === "string") return v.toLowerCase();
  }
  return undefined;
}

export function parseModrinthIndex(data: unknown): MrpackIndex {
  if (!data || typeof data !== "object") throw badZip("modrinth.index.json isn't a JSON object.");
  const idx = data as Record<string, unknown>;
  const name = typeof idx.name === "string" && idx.name.trim() ? idx.name.trim() : "Unnamed pack";
  const files: MrpackIndexFile[] = [];
  if (Array.isArray(idx.files)) {
    for (const f of idx.files) {
      if (!f || typeof f !== "object") continue;
      const rec = f as Record<string, unknown>;
      const path = safePackPath(typeof rec.path === "string" ? rec.path : "");
      if (!path) continue;
      const hashes = rec.hashes && typeof rec.hashes === "object" ? (rec.hashes as Record<string, unknown>) : {};
      files.push({
        path,
        sha512: typeof hashes.sha512 === "string" ? hashes.sha512 : undefined,
        sha1: typeof hashes.sha1 === "string" ? hashes.sha1 : undefined,
        bytes: typeof rec.fileSize === "number" && Number.isFinite(rec.fileSize) ? rec.fileSize : undefined,
        downloads: Array.isArray(rec.downloads)
          ? (rec.downloads as unknown[]).filter((d): d is string => typeof d === "string" && /^https?:\/\//.test(d))
          : [],
        client: envSide(rec, "client"),
        server: envSide(rec, "server"),
      });
    }
  }
  const dependencies: Record<string, string> = {};
  if (idx.dependencies && typeof idx.dependencies === "object") {
    for (const [k, v] of Object.entries(idx.dependencies as Record<string, unknown>)) {
      if (typeof v === "string") dependencies[k.toLowerCase()] = v;
    }
  }
  return {
    name,
    versionId: typeof idx.versionId === "string" ? idx.versionId : undefined,
    summary: typeof idx.summary === "string" ? idx.summary : undefined,
    files,
    dependencies,
  };
}

/** Pack files that must not be installed on a server (client-side only). */
export function isClientOnlyFile(file: MrpackIndexFile): boolean {
  if (file.server === "unsupported") return true;
  if (file.server === "optional" && file.client === "required") return true;
  return false;
}

// ---------------------------------------------------------------------------
// Loader mapping — pack loader id → our server type
// ---------------------------------------------------------------------------

export interface PackSuggestion {
  /** Best-fit CreateServerInput type. */
  type: MinecraftServerType;
  /** The pack's loader id (fabric-loader, forge, …). */
  loader: string;
  /** Minecraft game version. */
  version: string;
}

const DEP_LOADER_TYPE: Record<string, MinecraftServerType> = {
  "fabric-loader": "fabric",
  "quilt-loader": "fabric",
  forge: "forge",
  neoforge: "forge",
};

/** Loaders our create-server enum can actually run. Quilts/NeoForge map to fabric/forge best-effort. */
export function loaderFromDependencies(deps: Record<string, string>): PackSuggestion | null {
  const version = deps.minecraft ?? "latest";
  for (const key of ["fabric-loader", "quilt-loader", "neoforge", "forge"]) {
    if (deps[key]) return { type: DEP_LOADER_TYPE[key], loader: key, version };
  }
  return null;
}

/** Which of our server types can host a pack built for `loader`. */
export function serverTypesForLoader(loader: string): MinecraftServerType[] {
  const type = DEP_LOADER_TYPE[loader];
  return type ? [type] : [];
}

// ---------------------------------------------------------------------------
// mmc-pack.json (Prism / MultiMC exports)
// ---------------------------------------------------------------------------

interface MmcComponent {
  uid?: string;
  cachedName?: string;
  version?: string;
}

const MMC_LOADER_UID: { uid: string; type: MinecraftServerType; loader: string }[] = [
  { uid: "net.fabricmc.fabric-loader", type: "fabric", loader: "fabric-loader" },
  { uid: "org.quiltmc.quilt-loader", type: "fabric", loader: "quilt-loader" },
  { uid: "net.neoforged", type: "forge", loader: "neoforge" },
  { uid: "net.minecraftforge", type: "forge", loader: "forge" },
];

function parseMmcPackJson(data: unknown): MmcComponent[] {
  if (!data || typeof data !== "object") return [];
  const components = (data as Record<string, unknown>).components;
  if (!Array.isArray(components)) return [];
  return components.filter((c): c is MmcComponent => !!c && typeof c === "object");
}

function instanceName(cfg: string): string | null {
  for (const line of cfg.split(/\r?\n/)) {
    const m = /^name\s*=\s*(.+)$/.exec(line.trim());
    if (m) return m[1].trim().slice(0, 60) || null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pack preview
// ---------------------------------------------------------------------------

export interface PackFileView {
  /** Where the file lands inside the server data dir. */
  path: string;
  bytes?: number;
  /** "index" = downloaded from a url, "override" = packed inside the archive. */
  source: "index" | "override";
  /** Why the file is skipped; absent when it would install. */
  skip?: string;
}

export interface PackPreview {
  kind: "mrpack" | "mmc";
  name: string;
  summary?: string;
  /** Suggested new-server facts (MMC always, mrpack when it names a loader). */
  suggested?: PackSuggestion & { name?: string };
  files: PackFileView[];
}

/**
 * Classify an uploaded pack zip. Pure inspection — nothing is written.
 * Throws ServiceError(400) when the buffer isn't a zip, or the zip isn't a
 * recognized pack format.
 */
export function previewPackZip(buf: Buffer): PackPreview {
  const entries = readZipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));

  const indexEntry = byName.get("modrinth.index.json");
  if (indexEntry) {
    const idx = parseModrinthIndex(JSON.parse(extractZipEntry(buf, indexEntry).toString("utf8")));
    const files: PackFileView[] = idx.files.map((f) => ({
      path: f.path,
      bytes: f.bytes,
      source: "index",
      skip: isClientOnlyFile(f) ? "client-side only" : undefined,
    }));
    for (const e of entries) {
      if (e.dir || e.name === "modrinth.index.json") continue;
      if (e.name.startsWith("overrides/")) {
        const path = safePackPath(e.name.slice("overrides/".length));
        if (path) files.push({ path, bytes: e.size, source: "override" });
        continue;
      }
      if (e.name.startsWith("client-overrides/")) {
        const path = safePackPath(e.name.slice("client-overrides/".length));
        if (path) files.push({ path, bytes: e.size, source: "override", skip: "client-side only" });
        continue;
      }
      // Anything else at the zip root is pack metadata — ignored.
    }
    const suggested = loaderFromDependencies(idx.dependencies);
    return {
      kind: "mrpack",
      name: idx.name,
      summary: idx.summary,
      ...(suggested ? { suggested } : {}),
      files,
    };
  }

  const mmcEntry = byName.get("mmc-pack.json");
  if (mmcEntry) {
    const components = parseMmcPackJson(JSON.parse(extractZipEntry(buf, mmcEntry).toString("utf8")));
    const game = components.find((c) => c.uid === "net.minecraft" || c.cachedName === "Minecraft");
    const loaderComp = components.find((c) =>
      MMC_LOADER_UID.some((l) => l.uid === c.uid) ||
      MMC_LOADER_UID.some((l) => l.loader.split("-")[0] === (c.cachedName ?? "").toLowerCase().replace(/\s+loader$/i, "")),
    );
    const loader = loaderComp
      ? (MMC_LOADER_UID.find((l) => l.uid === loaderComp.uid) ??
        MMC_LOADER_UID.find((l) => l.loader.split("-")[0] === (loaderComp.cachedName ?? "").toLowerCase().replace(/\s+loader$/i, "")))
      : null;
    const cfgEntry = byName.get("instance.cfg");
    const name = cfgEntry ? instanceName(extractZipEntry(buf, cfgEntry).toString("utf8")) : null;

    const files: PackFileView[] = [];
    for (const e of entries) {
      if (e.dir) continue;
      // Instance files live under "minecraft/" (optionally "<instance>/minecraft/").
      const m = /^(?:[^/]+\/)?minecraft\/(.+)$/.exec(e.name);
      if (!m) continue;
      const path = safePackPath(m[1]);
      if (path) files.push({ path, bytes: e.size, source: "override" });
    }

    return {
      kind: "mmc",
      name: name ?? "Prism instance",
      ...(loaderComp || game
        ? {
            suggested: {
              type: loader?.type ?? "vanilla",
              loader: loader?.loader ?? "none",
              version: game?.version ?? "latest",
              ...(name ? { name } : {}),
            },
          }
        : {}),
      files,
    };
  }

  throw new ServiceError(400, "That zip isn't a modpack Home understands.", {
    code: "unknown_pack",
    hint: "Import a Modrinth .mrpack or a Prism Launcher / MultiMC instance export.",
  });
}
